// Copyright (c) 2026, your organization
// Client script for Fund Summary -> "Summary" tab (setup) + "Carry" tab.
//
// "Carry setup" (Carry Vehicle Type, Parent Fund, Fund Currency, First
// Investment Date, Carry Streams, Escrow Applicable, Named Pools) lives
// on the Summary tab as PLAIN NATIVE FIELDS - a Section Break + Column
// Break + ordinary Select/Link/Date fields, and Named Pools is a plain
// native Table field. No custom rendering for that section - the two
// small helpers below (sync_vesting_rule_display, and the Named Pools
// Pool-field query filter) are the only JS this section needs.
//
// The five panels below, all on the "Carry" tab, are different: each is
// rendered as ONE custom HTML block so it can match a fixed design
// pixel-for-pixel instead of looking like a native Frappe form/grid, and
// each feeds the next in the carry process:
//   1. carry_dashboard_html      - "Carry administration": a COMPUTED,
//      READ-ONLY roll-up per participant (Entitled/Vested/Realised/At
//      risk/Paid/Remaining ITD) - nothing here is typed in. It's derived
//      live from panels 2-5: who's a participant and their % comes from
//      Carry allocation, the pool's $ size comes from Carry pool, %
//      vested comes from Fund vesting schedule, and Paid ITD is summed
//      from POSTED Carry Distribution documents. There is no backing
//      Table field for this panel any more (the old carry_participants /
//      total_carried_interest fields were removed) - it has nothing of
//      its own to store.
//   2. carry_allocation_html     - "Carry allocation": per-participant %
//      entitlement, effective-dated, per stream (Fund carry / a Deal).
//      This is the SOURCE panel 1 reads "who owns what %" from.
//   3. carry_pool_html           - "Carry pool": the fund's own $ carry
//      valuation over time, per stream (Realised/Unrealised/Total CI).
//      This is the SOURCE panel 1 reads "how big is the pool" from -
//      its latest row per stream, times a participant's % on that
//      stream, is that participant's Entitled ITD.
//   4. carry_vesting_html        - "Fund vesting schedule": one rule
//      (basis/start/duration) that generates a cumulative vesting %
//      curve. This is the SOURCE panel 1 reads "% vested as of the As of
//      date" from (one fund-wide curve, applied to every participant).
//   5. carry_distributions_html  - "Carry distributions": real, postable
//      Carry Distribution documents. This is the SOURCE panel 1 reads
//      "Paid ITD" from - a distribution only affects panel 1 once it's
//      POSTED, summed server-side (see carry_distribution.py's
//      get_paid_totals_by_participant).
// Panels 2-4's backing fields (carry_allocations, carry_pool_valuations,
// vesting_basis/start/duration) are hidden from the form and only ever
// read/written through this script. Panel 1's "As of" date is NOT a
// backing field at all any more - it's a pure client-side viewing
// parameter (frm.__carry_as_of_date), never saved (see edit_as_of_date):
// changing it re-filters everything panel 1 reads from panels 2, 3 and 5
// down to data effective/dated on or before that date, so it always
// shows a snapshot as of that moment, not "today's numbers with a label
// stuck on them". Panel 5 has no backing field here at all - Carry
// Distribution is its own DocType,
// queried live. Panel 1 has no backing field either, for the opposite
// reason - it stores nothing, it only reads 2-5.

frappe.ui.form.on("Fund Summary", {
	refresh(frm) {
		inject_carry_css();
		sync_vesting_rule_display(frm);
		frm.set_query("pool", "carry_named_pools", () => ({ filters: { investor_type: "Pool" } }));
		render_carry_panel(frm);
		render_carry_allocation_panel(frm);
		render_carry_pool_panel(frm);
		render_vesting_panel(frm);
		render_carry_distributions_panel(frm);
	},
	// Named Pools is a plain native Table field (see the big comment
	// above), so unlike the Carry tab's custom panels nothing calls
	// frm.save() when you edit it - by default a native Frappe grid just
	// marks the form dirty and waits for you to press Ctrl+S/Save
	// yourself, same as typing into Fund Name. Every other section of
	// this app auto-saves the moment you make a change, so leaving Named
	// Pools as "type it, then remember to hit Save separately" reads as
	// broken/inconsistent (and a row can get lost if you navigate away
	// before saving). Frappe fires "<tablefield>_remove" on the PARENT
	// doctype's handler (this one) when a row is deleted from the grid -
	// call the same persist_changes (frm.dirty() + frm.save()) used
	// everywhere else so a deletion saves immediately too.
	carry_named_pools_remove(frm) {
		persist_changes(frm);
	},
});

// Per-row field triggers for the Named Pools grid, in contrast, are
// registered on the CHILD doctype's own handler, not the parent's -
// Frappe fires "pool"/"type" here right after you set that value in a
// row. Same persist_changes call, so filling in a row saves it right
// away too - Named Pools now behaves exactly like every other section.
frappe.ui.form.on("Carry Named Pool", {
	pool(frm) {
		persist_changes(frm);
	},
	type(frm) {
		persist_changes(frm);
	},
});

// Keeps the plain read-only "Vesting Rule" field on the Summary tab's
// Carry setup section in sync with the actual vesting rule fields
// (vesting_basis / vesting_duration_months), which are edited on the
// Carry tab's "Fund vesting schedule" panel, not here. Updates frm.doc
// directly and refreshes just this field's control instead of going
// through frm.set_value, so simply viewing the form doesn't mark it
// dirty - only real edits (via the Carry tab) should do that.
function sync_vesting_rule_display(frm) {
	let text =
		frm.doc.vesting_basis === "Custom schedule"
			? "Custom schedule"
			: `${cint(frm.doc.vesting_duration_months) || 0}-month straight-line (client default)`;
	if (frm.doc.vesting_rule_display !== text) {
		frm.doc.vesting_rule_display = text;
		frm.refresh_field("vesting_rule_display");
	}
}

// ---------------------------------------------------------------------
// Master render: Carry administration is a COMPUTED, READ-ONLY roll-up -
// nothing here is typed in. Every number comes from the other panels:
//   - who's a participant, and their % on each stream  -> Carry allocation
//     (only CURRENT rows - no effective_to - count)
//   - the $ size of each stream's pool (realised/total) -> Carry pool
//     valuations (latest row per stream)
//   - % vested as of the "as of" date                   -> Fund vesting
//     schedule (one fund-wide curve, applied to everyone)
//   - Paid ITD                                           -> POSTED Carry
//     Distribution documents (summed server-side, since distributions
//     and their Lines are a separate DocType, not stored on this form)
// There is deliberately no "add participant" / "edit row" / "New
// distribution" control on this panel any more - to change a number
// here, go edit the panel that actually owns that data (Carry
// allocation, Carry pool, Fund vesting schedule, or post a real Carry
// Distribution down in "Carry distributions").
// ---------------------------------------------------------------------
async function render_carry_panel(frm) {
	let wrapper = frm.fields_dict.carry_dashboard_html.$wrapper;
	if (!wrapper) return;

	if (frm.is_new()) {
		wrapper.html(`
			<div class="carry-panel">
				<div class="carry-header">
					<div class="carry-toolbar">
						<div class="carry-title">
							<span class="carry-title-main">Carry administration</span>
						</div>
					</div>
				</div>
				<div class="carry-empty" style="padding:16px;">Save this Fund Summary first - this panel is computed from Carry allocation, Carry pool, vesting, and posted distributions.</div>
			</div>
		`);
		return;
	}

	// "As of" is a pure client-side viewing parameter - it is NEVER saved
	// (see edit_as_of_date below), so it lives only on the in-memory frm
	// object, not on frm.doc. It resets to today if you navigate away and
	// back (a fresh frm), which is the intended "snapshot for right now,
	// not a stored setting" behaviour.
	if (!frm.__carry_as_of_date) frm.__carry_as_of_date = frappe.datetime.get_today();
	let as_of = frm.__carry_as_of_date;

	// Paint a skeleton immediately - Paid ITD needs a server round trip
	// (posted distributions live in a separate DocType) - so the panel
	// never sits blank while that's in flight.
	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Carry administration</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">${frappe.utils.escape_html(frm.doc.fund_name || "")}</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted carry-as-of" data-action="edit-date" title="Click to edit">as of ${frappe.datetime.str_to_user(as_of)}</span>
					</div>
					<div class="carry-actions">
						<button class="btn btn-default btn-sm" data-action="export-xls">Export to XLS</button>
					</div>
				</div>
			</div>
			<div class="carry-empty" style="padding:16px;">Loading…</div>
		</div>
	`);
	wrapper.find('[data-action="edit-date"]').on("click", () => edit_as_of_date(frm));

	// Everything below is a snapshot AS OF that date - data dated/effective
	// after it is ignored entirely, not just "not yet vested":
	//   - Carry allocation: the row whose effective_from..effective_to
	//     window actually COVERS as_of (not just "currently open" rows -
	//     this is exactly what the effective-dated history is for).
	//   - Carry pool valuations: the latest row per stream dated ON OR
	//     BEFORE as_of (a valuation dated after as_of hasn't "happened"
	//     yet as of that date, so it must not inflate Entitled ITD).
	//   - Paid ITD: only distributions dated ON OR BEFORE as_of (passed
	//     to the server, since posted distributions aren't loaded here).
	let stream_totals = compute_stream_totals(frm, as_of);
	let alloc_rows = (frm.doc.carry_allocations || []).filter((r) => is_allocation_active_as_of(r, as_of));
	let participants = [...new Set(alloc_rows.map((r) => r.participant))].sort((a, b) => a.localeCompare(b));

	let [paid_totals, investor_types] = await Promise.all([
		fetch_paid_totals(frm, as_of),
		fetch_investor_types(participants),
	]);

	// The tab may have moved on while this was loading - bail out quietly
	// rather than writing into a wrapper that's no longer on screen.
	if (!frm.fields_dict.carry_dashboard_html || !frm.fields_dict.carry_dashboard_html.$wrapper) return;

	let vested_pct = get_vesting_percent_as_of(frm, as_of) || 0;

	// A participant can have a current Carry allocation % on a stream that
	// has NO Carry pool valuation at all (as of this date) - e.g. someone
	// awarded 12% on a Deal before anyone's entered that Deal's valuation
	// yet. That stream then silently contributes $0 to Entitled ITD /
	// Realised below - correct given there's no $ figure to measure the %
	// against yet, but easy to mistake for a missed calculation if it's
	// not called out. Track which streams this happened for so the panel
	// can say so explicitly instead of just quietly under-counting.
	let missing_streams = new Set();

	let rows = participants.map((participant) => {
		let entitled_itd = 0;
		let realised = 0;
		alloc_rows
			.filter((r) => r.participant === participant)
			.forEach((r) => {
				let totals = stream_totals[stream_key(r)];
				if (!totals) {
					missing_streams.add(r.stream_type === "Deal" ? `Deal · ${r.deal}` : "Fund carry");
					return;
				}
				entitled_itd += (flt(r.percent_entitled) / 100) * totals.total_ci;
				realised += (flt(r.percent_entitled) / 100) * totals.realised;
			});
		let vested_entitled = entitled_itd * (vested_pct / 100);
		let at_risk = vested_entitled - realised;
		let paid_itd = flt(paid_totals[participant]);
		let remaining = entitled_itd - paid_itd;
		return {
			participant,
			status: investor_types[participant] === "Pool" ? "Pool" : "Employee",
			percent_vested: vested_pct,
			entitled_itd,
			vested_entitled,
			realised,
			at_risk,
			paid_itd,
			remaining,
		};
	});
	frm.__carry_admin_rows = rows; // cached so "Export to XLS" can read it after this async render

	let total_carried_interest = Object.values(stream_totals).reduce((s, t) => s + t.total_ci, 0);
	let totals = {
		entitled_itd: sum(rows, "entitled_itd"),
		vested_entitled: sum(rows, "vested_entitled"),
		realised: sum(rows, "realised"),
		at_risk: sum(rows, "at_risk"),
		paid_itd: sum(rows, "paid_itd"),
		remaining: sum(rows, "remaining"),
	};
	let unallocated = total_carried_interest - totals.vested_entitled;

	let cards = [
		{ label: "Total carried interest", value: total_carried_interest },
		{ label: "Allocated (vested, total)", value: totals.vested_entitled },
		{ label: "Allocated (realised)", value: totals.realised },
		{ label: "Unallocated / pools", value: unallocated },
		{ label: "Distributed ITD", value: totals.paid_itd },
	];

	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Carry administration</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">${frappe.utils.escape_html(frm.doc.fund_name || "")}</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted carry-as-of" data-action="edit-date" title="Click to edit">as of ${frappe.datetime.str_to_user(as_of)}</span>
					</div>
					<div class="carry-actions">
						<button class="btn btn-default btn-sm" data-action="export-xls">Export to XLS</button>
					</div>
				</div>
				<div class="carry-cards">
					${cards
						.map(
							(c) => `
						<div class="carry-card">
							<div class="carry-card-label">${frappe.utils.escape_html(c.label)}</div>
							<div class="carry-card-value">${format_money_plain(c.value)}</div>
						</div>`
						)
						.join("")}
				</div>
			</div>

			<div class="carry-table-wrap">
				<table class="carry-table">
					<thead>
						<tr>
							<th>Participant</th>
							<th>Status</th>
							<th class="num">% vested</th>
							<th class="num">Entitled ITD</th>
							<th class="num">Vested entitled</th>
							<th class="num">Realised</th>
							<th class="num">At risk</th>
							<th class="num">Paid ITD</th>
							<th class="num">Remaining</th>
						</tr>
					</thead>
					<tbody>
						${
							rows.length
								? rows.map((r) => row_html(r)).join("")
								: `<tr><td colspan="9" class="carry-empty">No current Carry allocation rows yet - add one in "Carry allocation" below to see participants here.</td></tr>`
						}
						${
							rows.length
								? `
						<tr class="carry-total-row">
							<td colspan="3">Total</td>
							<td class="num">${format_money_plain(totals.entitled_itd)}</td>
							<td class="num">${format_money_plain(totals.vested_entitled)}</td>
							<td class="num">${format_money_plain(totals.realised)}</td>
							<td class="num">${format_money_plain(totals.at_risk)}</td>
							<td class="num">${format_money_plain(totals.paid_itd)}</td>
							<td class="num">${format_money_plain(totals.remaining)}</td>
						</tr>`
								: ""
						}
					</tbody>
				</table>
			</div>

			<div class="carry-note carry-note-ok">
				<span class="carry-note-icon">&#10003;</span>
				<span>Allocated (vested) + Unallocated always ties to Total carried interest - both are derived from the same pool valuations, by construction.</span>
			</div>
			${
				missing_streams.size
					? `
			<div class="carry-note carry-note-warn">
				<span class="carry-note-icon">&#9888;</span>
				<span>No Carry pool valuation as of ${frappe.datetime.str_to_user(as_of)} for: ${[...missing_streams]
							.map((s) => frappe.utils.escape_html(s))
							.join(
								", "
							)} - participants allocated a % on ${missing_streams.size > 1 ? "these streams" : "this stream"} are counted as $0 Entitled ITD/Realised for it until a valuation is added below in Carry pool.</span>
			</div>`
					: ""
			}
		</div>
	`);

	wrapper.find('[data-action="edit-date"]').on("click", () => edit_as_of_date(frm));
	wrapper.find('[data-action="export-xls"]').on("click", () => export_carry_data(frm));
	wrapper.find('[data-action="open-investor"]').on("click", function () {
		frappe.set_route("Form", "Investor", $(this).attr("data-name"));
	});
}

function row_html(row) {
	let badge_class = row.status === "Pool" ? "carry-badge-pool" : "carry-badge-employee";
	return `
		<tr>
			<td><span class="carry-link" data-action="open-investor" data-name="${frappe.utils.escape_html(row.participant || "")}">${frappe.utils.escape_html(row.participant || "")}</span></td>
			<td><span class="carry-badge ${badge_class}">${frappe.utils.escape_html(row.status || "")}</span></td>
			<td class="num">${flt(row.percent_vested).toFixed(2)}</td>
			<td class="num">${format_money_plain(row.entitled_itd)}</td>
			<td class="num">${format_money_plain(row.vested_entitled)}</td>
			<td class="num">${format_money_plain(row.realised)}</td>
			<td class="num carry-at-risk">${format_money_plain(row.at_risk)}</td>
			<td class="num">${format_money_plain(row.paid_itd)}</td>
			<td class="num carry-remaining">${format_money_plain(row.remaining)}</td>
		</tr>`;
}

// "As of" is a genuine INPUT parameter (which snapshot date to view the
// whole panel as of), not a computed result, so it's still the one
// clickable thing on this panel - but it's a VIEWING choice, not data,
// so changing it must never save anything. It only updates the in-memory
// frm.__carry_as_of_date and re-renders this one panel - no frm.dirty(),
// no frm.save(), nothing else on the form is touched.
function edit_as_of_date(frm) {
	frappe.prompt(
		{ fieldname: "as_of", fieldtype: "Date", label: "As of", default: frm.__carry_as_of_date },
		(values) => {
			frm.__carry_as_of_date = values.as_of;
			render_carry_panel(frm);
		},
		"Set valuation date"
	);
}

// ---------------------------------------------------------------------
// Persistence: every add/edit/delete/import in EITHER panel calls this so
// the change is written to the database immediately (bench save), rather
// than sitting unsaved in the browser until someone happens to hit Ctrl+S.
// If the server rejects the save (permissions, validation, mandatory
// fields on the parent document, etc.) the real error is surfaced here
// instead of failing silently.
// ---------------------------------------------------------------------
function persist_changes(frm) {
	frm.dirty();
	render_carry_panel(frm);
	render_carry_allocation_panel(frm);
	render_carry_pool_panel(frm);
	render_vesting_panel(frm);

	if (frm.is_new()) {
		frappe.show_alert({
			message: "Change kept in the form. Save the Fund Summary document (Ctrl+S) once to create it, then further changes here save automatically.",
			indicator: "orange",
		});
		return;
	}

	frm.save().then(() => {
		frappe.show_alert({ message: "Saved", indicator: "green" });
		render_carry_panel(frm);
		render_carry_allocation_panel(frm);
		render_carry_pool_panel(frm);
		render_vesting_panel(frm);
	}).catch((err) => {
		let message = (err && err.message) || JSON.stringify(err) || "Unknown error - check bench logs.";

		// "Document has been modified after you have opened it" is Frappe's
		// normal optimistic-locking check - it means the copy of this Fund
		// Summary sitting in THIS browser tab is older than what's now in
		// the database (posting a distribution in panel 5, an edit from
		// another tab/user, etc. all bump the timestamp). The fix is
		// always the same: reload to get the current version, then redo
		// the edit - there's no way to "merge" it automatically, so offer
		// a one-click reload instead of just showing the raw error.
		if (message.indexOf("modified after you have opened it") !== -1) {
			frappe.warn(
				"This page is out of date",
				"Someone (or another panel/tab) saved a change to this fund since this page was loaded, so your edit here " +
					"couldn't be saved on top of it. Nothing was lost server-side - you just need to reload to get the " +
					"current version, then make the edit again.",
				() => frm.reload_doc(),
				"Reload now"
			);
			return;
		}

		frappe.msgprint({
			title: "Could not save to the database",
			indicator: "red",
			message:
				"Your change is still showing in the browser but was NOT saved to the database. " +
				"This is a backend error, not a display issue - check the message below (or the browser console / bench logs for the full traceback):<br><br>" +
				frappe.utils.escape_html(message),
		});
	});
}

// Read-only export of the CURRENT computed roll-up (whatever was last
// rendered) - there's no import counterpart any more, since nothing on
// this panel is hand-entered.
function export_carry_data(frm) {
	let rows = frm.__carry_admin_rows || [];
	let header = [
		"Participant",
		"Status",
		"% vested",
		"Entitled ITD",
		"Vested entitled",
		"Realised",
		"At risk",
		"Paid ITD",
		"Remaining",
	];
	let data = rows.map((r) => [
		r.participant,
		r.status,
		r.percent_vested,
		r.entitled_itd,
		r.vested_entitled,
		r.realised,
		r.at_risk,
		r.paid_itd,
		r.remaining,
	]);
	frappe.tools.downloadify(data, header, `${frm.doc.fund_name || "Fund"} - Carry`);
}

// =======================================================================
// SECTION 2: "Carry allocation" panel - carry_allocation_html
// One row per participant per stream (Fund carry, or a specific Deal),
// with an effective-dated history: a row with no `effective_to` is
// "current"; older superseded rows stay in the table (hidden by default,
// shown when "show history" is checked) so you can always see which %
// applied when a given period's carry was earned.
// =======================================================================
function render_carry_allocation_panel(frm) {
	let wrapper = frm.fields_dict.carry_allocation_html.$wrapper;
	if (!wrapper) return;

	let all_rows = frm.doc.carry_allocations || [];
	let show_history = !!frm.__carry_show_allocation_history;
	let rows = (show_history ? all_rows.slice() : all_rows.filter((r) => !r.effective_to)).sort((a, b) => {
		if (a.stream_type !== b.stream_type) return a.stream_type === "Fund" ? -1 : 1;
		if (a.stream_type === "Deal" && a.deal !== b.deal) return (a.deal || "").localeCompare(b.deal || "");
		return (a.effective_from || "").localeCompare(b.effective_from || "");
	});

	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Carry allocation</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">Grid — one row per participant per stream</span>
					</div>
					<div class="carry-actions carry-actions-with-check">
						<label class="carry-checkbox-label">
							<input type="checkbox" class="carry-show-history" ${show_history ? "checked" : ""}/> show history
						</label>
						<button class="btn btn-default btn-sm" data-action="award-from-pool">Award from pool</button>
						<button class="btn btn-default btn-sm" data-action="template">Template</button>
						<button class="btn btn-dark btn-sm" data-action="add-allocation">Add</button>
					</div>
				</div>
				<div class="carry-info-note">
					<b>Effective from</b> = business date the award/reallocation takes effect (defaults to joining date for
					an initial award, today for a reallocation; editable, back-dating needs permission). The engine reads
					it to know which % applied when each period's carry was earned.
				</div>
			</div>

			<div class="carry-table-wrap">
				<table class="carry-table">
					<thead>
						<tr>
							<th>Participant</th>
							<th>Stream / Deal</th>
							<th class="num">% entitled</th>
							<th>Effective from</th>
							<th>Effective to</th>
							<th>Reason</th>
							<th class="carry-row-action-col"></th>
						</tr>
					</thead>
					<tbody>
						${rows.length ? rows.map((r) => allocation_row_html(r)).join("") : `<tr><td colspan="7" class="carry-empty">No allocations yet. Click "Add" to create one.</td></tr>`}
					</tbody>
				</table>
			</div>
		</div>
	`);

	bind_allocation_events(frm, wrapper);
}

function allocation_row_html(row) {
	let stream_cell =
		row.stream_type === "Deal"
			? `<span class="carry-muted">Deal &middot;</span> <span class="carry-link" data-action="open-deal" data-deal="${frappe.utils.escape_html(row.deal || "")}">${frappe.utils.escape_html(row.deal || "")}</span>`
			: `Fund carry`;
	return `
		<tr data-row-name="${row.name}" class="${row.effective_to ? "carry-row-closed" : ""}">
			<td><span class="carry-link" data-action="edit-allocation">${frappe.utils.escape_html(row.participant || "")}</span></td>
			<td>${stream_cell}</td>
			<td class="num">${flt(row.percent_entitled).toFixed(2)}</td>
			<td>${row.effective_from ? frappe.datetime.str_to_user(row.effective_from) : ""}</td>
			<td>${row.effective_to ? frappe.datetime.str_to_user(row.effective_to) : "current"}</td>
			<td>${frappe.utils.escape_html(row.reason || "")}</td>
			<td class="carry-row-action-col"><span class="carry-row-delete" data-action="delete-allocation" title="Delete">&times;</span></td>
		</tr>`;
}

function bind_allocation_events(frm, wrapper) {
	wrapper.find(".carry-show-history").on("change", function () {
		frm.__carry_show_allocation_history = $(this).is(":checked");
		render_carry_allocation_panel(frm);
	});
	wrapper.find('[data-action="add-allocation"]').on("click", () => open_allocation_dialog(frm));
	wrapper.find('[data-action="award-from-pool"]').on("click", () => open_award_from_pool_dialog(frm));
	wrapper.find('[data-action="template"]').on("click", () => open_template_dialog(frm));

	wrapper.find('tr[data-row-name] [data-action="edit-allocation"]').on("click", function () {
		let row_name = $(this).closest("tr").attr("data-row-name");
		let row = (frm.doc.carry_allocations || []).find((r) => r.name === row_name);
		if (row) open_allocation_dialog(frm, row);
	});
	wrapper.find('[data-action="open-deal"]').on("click", function (e) {
		e.stopPropagation();
		let deal = $(this).attr("data-deal");
		if (deal) frappe.set_route("Form", "Deal", deal);
	});
	wrapper.find('tr[data-row-name] [data-action="delete-allocation"]').on("click", function (e) {
		e.stopPropagation();
		let row_name = $(this).closest("tr").attr("data-row-name");
		delete_allocation_row(frm, row_name);
	});
}

function open_allocation_dialog(frm, existing_row) {
	let is_edit = !!existing_row;
	let d;
	d = new frappe.ui.Dialog({
		title: is_edit ? "Edit allocation" : "Add allocation",
		fields: [
			{ fieldname: "participant", fieldtype: "Link", options: "Investor", label: "Participant", reqd: 1 },
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nDeal",
				label: "Stream",
				default: "Fund",
				reqd: 1,
			},
			{
				fieldname: "deal",
				fieldtype: "Link",
				options: "Deal",
				label: "Deal",
				depends_on: 'eval:doc.stream_type=="Deal"',
				mandatory_depends_on: 'eval:doc.stream_type=="Deal"',
			},
			{ fieldname: "cb1", fieldtype: "Column Break" },
			{ fieldname: "percent_entitled", fieldtype: "Percent", label: "% entitled", reqd: 1 },
			{
				fieldname: "effective_from",
				fieldtype: "Date",
				label: "Effective from",
				default: frappe.datetime.get_today(),
				reqd: 1,
			},
			{ fieldname: "effective_to", fieldtype: "Date", label: "Effective to (blank = current)" },
			{
				fieldname: "reason",
				fieldtype: "Select",
				options: "Initial award\nPool award\nDeal award\nReallocation\nOther",
				default: "Initial award",
			},
		],
		primary_action_label: is_edit ? "Save" : "Add",
		primary_action(values) {
			let row = existing_row || frm.add_child("carry_allocations", {});
			row.participant = values.participant;
			row.stream_type = values.stream_type;
			row.deal = values.stream_type === "Deal" ? values.deal : null;
			row.percent_entitled = flt(values.percent_entitled);
			row.effective_from = values.effective_from;
			row.effective_to = values.effective_to || null;
			row.reason = values.reason;
			persist_changes(frm);
			d.hide();
		},
	});
	if (is_edit) {
		d.set_values({
			participant: existing_row.participant,
			stream_type: existing_row.stream_type,
			deal: existing_row.deal,
			percent_entitled: existing_row.percent_entitled,
			effective_from: existing_row.effective_from,
			effective_to: existing_row.effective_to,
			reason: existing_row.reason,
		});
	}
	d.show();
}

function delete_allocation_row(frm, row_name) {
	frappe.confirm("Delete this allocation row?", () => {
		let rows = frm.doc.carry_allocations || [];
		let idx = rows.findIndex((r) => r.name === row_name);
		if (idx === -1) return;
		rows.splice(idx, 1);
		rows.forEach((r, i) => (r.idx = i + 1));
		persist_changes(frm);
	});
}

// "Award from pool" - ASSUMPTION (screenshot didn't specify the exact
// mechanics, this is the standard cap-table pattern for it): finds the
// pool's current (effective_to blank) row for the chosen stream, closes it
// out as of the day before the new effective date, and reopens it with its
// % reduced by the awarded amount. The target participant's current row on
// that same stream (if any) is closed out the same way and reopened with
// the awarded % added; if they had no row yet, a fresh "Pool award" row is
// created instead. This preserves full history rather than overwriting %s
// in place - which is what the "show history" checkbox and Effective
// to/from columns are for.
function open_award_from_pool_dialog(frm) {
	let d;
	d = new frappe.ui.Dialog({
		title: "Award from pool",
		fields: [
			{ fieldname: "participant", fieldtype: "Link", options: "Investor", label: "Award to", reqd: 1 },
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nDeal",
				label: "Stream",
				default: "Fund",
				reqd: 1,
			},
			{
				fieldname: "deal",
				fieldtype: "Link",
				options: "Deal",
				label: "Deal",
				depends_on: 'eval:doc.stream_type=="Deal"',
				mandatory_depends_on: 'eval:doc.stream_type=="Deal"',
			},
			{ fieldname: "percent_entitled", fieldtype: "Percent", label: "% to award", reqd: 1 },
			{
				fieldname: "effective_from",
				fieldtype: "Date",
				label: "Effective from",
				default: frappe.datetime.get_today(),
				reqd: 1,
			},
		],
		primary_action_label: "Award",
		primary_action(values) {
			frappe.db.get_list("Investor", { filters: { investor_type: "Pool" }, pluck: "name" }).then((pool_names) => {
				if (!pool_names.length) {
					frappe.msgprint(
						"No Investor is marked as Investor Type = Pool yet. Create one (or mark an existing Investor as Pool) first."
					);
					return;
				}
				let rows = frm.doc.carry_allocations || [];
				let same_stream = (r) =>
					r.stream_type === values.stream_type && (values.stream_type === "Fund" || r.deal === values.deal);
				let pool_row = rows.find((r) => pool_names.includes(r.participant) && same_stream(r) && !r.effective_to);

				if (!pool_row) {
					frappe.msgprint(
						"No active (current) pool allocation found for this stream. Add one first via 'Add', with the pool Investor as participant."
					);
					return;
				}
				if (flt(values.percent_entitled) > flt(pool_row.percent_entitled)) {
					frappe.msgprint(
						`The pool only has ${flt(pool_row.percent_entitled).toFixed(2)}% currently allocated on this stream - can't award ${values.percent_entitled}%.`
					);
					return;
				}

				let day_before = frappe.datetime.add_days(values.effective_from, -1);

				// Close out the pool's current row, reopen with the reduced %.
				pool_row.effective_to = day_before;
				frm.add_child("carry_allocations", {
					participant: pool_row.participant,
					stream_type: pool_row.stream_type,
					deal: pool_row.deal,
					percent_entitled: flt(pool_row.percent_entitled) - flt(values.percent_entitled),
					effective_from: values.effective_from,
					effective_to: null,
					reason: "Reallocation",
				});

				// Close out the target's current row on this stream (if any) and
				// reopen with the awarded % added; otherwise start a fresh row.
				let target_row = rows.find((r) => r.participant === values.participant && same_stream(r) && !r.effective_to);
				if (target_row) {
					target_row.effective_to = day_before;
					frm.add_child("carry_allocations", {
						participant: values.participant,
						stream_type: values.stream_type,
						deal: values.stream_type === "Deal" ? values.deal : null,
						percent_entitled: flt(target_row.percent_entitled) + flt(values.percent_entitled),
						effective_from: values.effective_from,
						effective_to: null,
						reason: "Reallocation",
					});
				} else {
					frm.add_child("carry_allocations", {
						participant: values.participant,
						stream_type: values.stream_type,
						deal: values.stream_type === "Deal" ? values.deal : null,
						percent_entitled: flt(values.percent_entitled),
						effective_from: values.effective_from,
						effective_to: null,
						reason: "Pool award",
					});
				}

				persist_changes(frm);
				d.hide();
			});
		},
	});
	d.show();
}

// "Template" - ASSUMPTION (also unspecified by the screenshot): gives you
// a blank CSV with the right headers to fill in offline, and a place to
// upload it back for bulk-adding rows (there's no separate "Import" button
// in this panel the way there is in Carry administration, so Template
// does double duty as both template + bulk import).
function open_template_dialog(frm) {
	let d = new frappe.ui.Dialog({
		title: "Allocation template",
		fields: [
			{
				fieldname: "note",
				fieldtype: "HTML",
				options:
					"<p>Download a blank CSV template, fill it in (one row per participant per stream), then upload it " +
					"below to add rows in bulk. Columns: <code>participant, stream_type, deal, percent_entitled, " +
					"effective_from, effective_to, reason</code>. <code>participant</code> must match an existing " +
					"Investor's name; <code>stream_type</code> is <code>Fund</code> or <code>Deal</code>; " +
					"<code>deal</code> is only needed when stream_type is Deal.</p>",
			},
			{
				fieldname: "download",
				fieldtype: "Button",
				label: "Download template",
				click() {
					let header = [
						"participant",
						"stream_type",
						"deal",
						"percent_entitled",
						"effective_from",
						"effective_to",
						"reason",
					];
					let sample = ["Alex Morgan", "Fund", "", "33.00", "2016-06-30", "", "Initial award"];
					let csv = header.join(",") + "\n" + sample.join(",") + "\n";
					let blob = new Blob([csv], { type: "text/csv" });
					let url = URL.createObjectURL(blob);
					let a = document.createElement("a");
					a.href = url;
					a.download = "carry_allocation_template.csv";
					a.click();
					URL.revokeObjectURL(url);
				},
			},
			{ fieldname: "sb1", fieldtype: "Section Break" },
			{ fieldname: "file", fieldtype: "Attach", label: "Upload filled CSV" },
		],
		primary_action_label: "Import",
		primary_action(values) {
			if (!values.file) {
				frappe.msgprint("Choose a filled CSV file first, or just close this if you only wanted the template.");
				return;
			}
			fetch(values.file)
				.then((r) => r.text())
				.then((text) => {
					let rows = parse_csv(text);
					rows.forEach((r) => {
						frm.add_child("carry_allocations", {
							participant: r.participant,
							stream_type: r.stream_type || "Fund",
							deal: r.deal || null,
							percent_entitled: flt(r.percent_entitled),
							effective_from: r.effective_from,
							effective_to: r.effective_to || null,
							reason: r.reason || "Initial award",
						});
					});
					persist_changes(frm);
					frappe.show_alert({ message: `Imported ${rows.length} row(s)`, indicator: "green" });
					d.hide();
				})
				.catch(() => frappe.msgprint("Could not read the uploaded file."));
		},
	});
	d.show();
}

// =======================================================================
// SECTION 3: "Carry pool" panel - carry_pool_html
// One row per date per stream: the fund's own $ carry valuation, split
// Realised / Unrealised, with Total CI = the two summed. The LATEST row
// per stream is what Carry administration reads its "Total carried
// interest" card and every participant's Entitled ITD / Realised from -
// computed fresh on every render (compute_stream_totals), never synced
// into a stored field.
// =======================================================================
function render_carry_pool_panel(frm) {
	let wrapper = frm.fields_dict.carry_pool_html.$wrapper;
	if (!wrapper) return;

	let rows = (frm.doc.carry_pool_valuations || [])
		.slice()
		.sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.stream_type || "").localeCompare(b.stream_type || ""));

	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Carry pool (carried interest valuations)</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">Grid — cumulative per date per stream</span>
					</div>
					<div class="carry-actions">
						<button class="btn btn-default btn-sm" data-action="import-pool">Import data</button>
						<button class="btn btn-default btn-sm" data-action="add-pool">Add</button>
					</div>
				</div>
			</div>

			<div class="carry-table-wrap">
				<table class="carry-table">
					<thead>
						<tr>
							<th>Date</th>
							<th>Stream</th>
							<th class="num">Realised</th>
							<th class="num">Unrealised</th>
							<th class="num">Total CI</th>
							<th class="carry-row-action-col"></th>
						</tr>
					</thead>
					<tbody>
						${rows.length ? rows.map((r) => pool_row_html(r)).join("") : `<tr><td colspan="6" class="carry-empty">No valuations yet. Click "Add" to create one.</td></tr>`}
					</tbody>
				</table>
			</div>
		</div>
	`);

	bind_pool_events(frm, wrapper);
}

function pool_row_html(row) {
	let total_ci = flt(row.realised) + flt(row.unrealised);
	let stream_cell =
		row.stream_type === "Deal"
			? `<span class="carry-muted">Deal &middot;</span> <span class="carry-link" data-action="open-deal-pool" data-deal="${frappe.utils.escape_html(row.deal || "")}">${frappe.utils.escape_html(row.deal || "")}</span>`
			: `Fund carry`;
	return `
		<tr data-row-name="${row.name}">
			<td><span class="carry-link" data-action="edit-pool">${row.date ? frappe.datetime.str_to_user(row.date) : ""}</span></td>
			<td>${stream_cell}</td>
			<td class="num">${format_money_plain(row.realised)}</td>
			<td class="num">${format_money_plain(row.unrealised)}</td>
			<td class="num carry-remaining">${format_money_plain(total_ci)}</td>
			<td class="carry-row-action-col"><span class="carry-row-delete" data-action="delete-pool" title="Delete">&times;</span></td>
		</tr>`;
}

function bind_pool_events(frm, wrapper) {
	wrapper.find('[data-action="add-pool"]').on("click", () => open_pool_dialog(frm));
	wrapper.find('[data-action="import-pool"]').on("click", () => import_pool_data(frm));
	wrapper.find('tr[data-row-name] [data-action="edit-pool"]').on("click", function () {
		let row_name = $(this).closest("tr").attr("data-row-name");
		let row = (frm.doc.carry_pool_valuations || []).find((r) => r.name === row_name);
		if (row) open_pool_dialog(frm, row);
	});
	wrapper.find('[data-action="open-deal-pool"]').on("click", function (e) {
		e.stopPropagation();
		let deal = $(this).attr("data-deal");
		if (deal) frappe.set_route("Form", "Deal", deal);
	});
	wrapper.find('tr[data-row-name] [data-action="delete-pool"]').on("click", function (e) {
		e.stopPropagation();
		let row_name = $(this).closest("tr").attr("data-row-name");
		frappe.confirm("Delete this valuation row?", () => {
			let rows = frm.doc.carry_pool_valuations || [];
			let idx = rows.findIndex((r) => r.name === row_name);
			if (idx === -1) return;
			rows.splice(idx, 1);
			rows.forEach((r, i) => (r.idx = i + 1));
			persist_changes(frm);
		});
	});
}

function open_pool_dialog(frm, existing_row) {
	let is_edit = !!existing_row;
	let d = new frappe.ui.Dialog({
		title: is_edit ? "Edit valuation" : "Add valuation",
		fields: [
			{ fieldname: "date", fieldtype: "Date", label: "Date", reqd: 1, default: frappe.datetime.get_today() },
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nDeal",
				label: "Stream",
				default: "Fund",
				reqd: 1,
			},
			{
				fieldname: "deal",
				fieldtype: "Link",
				options: "Deal",
				label: "Deal",
				depends_on: 'eval:doc.stream_type=="Deal"',
				mandatory_depends_on: 'eval:doc.stream_type=="Deal"',
			},
			{ fieldname: "cb1", fieldtype: "Column Break" },
			{ fieldname: "realised", fieldtype: "Currency", label: "Realised", default: 0 },
			{ fieldname: "unrealised", fieldtype: "Currency", label: "Unrealised", default: 0 },
		],
		primary_action_label: is_edit ? "Save" : "Add",
		primary_action(values) {
			let row = existing_row || frm.add_child("carry_pool_valuations", {});
			row.date = values.date;
			row.stream_type = values.stream_type;
			row.deal = values.stream_type === "Deal" ? values.deal : null;
			row.realised = flt(values.realised);
			row.unrealised = flt(values.unrealised);
			row.total_ci = flt(values.realised) + flt(values.unrealised);
			persist_changes(frm);
			d.hide();
		},
	});
	if (is_edit) {
		d.set_values({
			date: existing_row.date,
			stream_type: existing_row.stream_type,
			deal: existing_row.deal,
			realised: existing_row.realised,
			unrealised: existing_row.unrealised,
		});
	}
	d.show();
}

function import_pool_data(frm) {
	let d = new frappe.ui.Dialog({
		title: "Import carry pool data",
		fields: [
			{
				fieldname: "note",
				fieldtype: "HTML",
				options:
					"<p>Upload a CSV with columns: <code>date, stream_type, deal, realised, unrealised</code>. " +
					"<code>stream_type</code> is <code>Fund</code> or <code>Deal</code>; <code>deal</code> only needed " +
					"when stream_type is Deal.</p>",
			},
			{ fieldname: "file", fieldtype: "Attach", label: "CSV file", reqd: 1 },
		],
		primary_action_label: "Import",
		primary_action(values) {
			fetch(values.file)
				.then((r) => r.text())
				.then((text) => {
					let rows = parse_csv(text);
					rows.forEach((r) => {
						let row = frm.add_child("carry_pool_valuations", {
							date: r.date,
							stream_type: r.stream_type || "Fund",
							deal: r.deal || null,
							realised: flt(r.realised),
							unrealised: flt(r.unrealised),
						});
						row.total_ci = flt(row.realised) + flt(row.unrealised);
					});
					persist_changes(frm);
					frappe.show_alert({ message: `Imported ${rows.length} row(s)`, indicator: "green" });
					d.hide();
				})
				.catch(() => frappe.msgprint("Could not read the uploaded file."));
		},
	});
	d.show();
}

// =======================================================================
// SECTION 4: "Fund vesting schedule" panel - carry_vesting_html
// A single rule (basis/start/duration) generates the whole cumulative %
// curve client-side - there's no per-row storage for the schedule itself,
// it's always derived fresh from the three fields, so editing the rule
// instantly regenerates every row.
// =======================================================================
function compute_vesting_schedule(frm) {
	let start = frm.doc.vesting_start_date;
	let months = cint(frm.doc.vesting_duration_months) || 0;
	if (!start || !months) return [];

	let years = Math.round(months / 12);
	let schedule = [];
	for (let i = 0; i <= years; i++) {
		let date = frappe.datetime.add_months(start, i * 12);
		let pct = Math.min(100, flt((i * 12 * 100) / months));
		schedule.push({ date, cumulative_pct: flt(pct.toFixed(2)) });
	}
	return schedule;
}

// Used by panel 1's "New distribution" dialog to suggest % vested. Steps
// through the schedule (same logic a real vesting engine uses: you're
// vested at whatever the last milestone on/before the as-of date says).
function get_vesting_percent_as_of(frm, as_of_date) {
	let schedule = compute_vesting_schedule(frm);
	if (!schedule.length || !as_of_date) return null;
	let pct = 0;
	for (let point of schedule) {
		if (point.date <= as_of_date) pct = point.cumulative_pct;
	}
	return pct;
}

function render_vesting_panel(frm) {
	let wrapper = frm.fields_dict.carry_vesting_html.$wrapper;
	if (!wrapper) return;

	let schedule = compute_vesting_schedule(frm);

	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Fund vesting schedule</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">Form + grid — rule: ${cint(frm.doc.vesting_duration_months) || 0}-month straight-line</span>
					</div>
					<div class="carry-actions">
						<button class="btn btn-default btn-sm" data-action="edit-vesting">Edit</button>
					</div>
				</div>
				<div class="carry-vesting-form">
					<div>
						<div class="carry-card-label">Basis</div>
						<div class="carry-vesting-value">${frappe.utils.escape_html(frm.doc.vesting_basis || "—")}</div>
					</div>
					<div>
						<div class="carry-card-label">Start (first quarter-end)</div>
						<div class="carry-vesting-value">${frm.doc.vesting_start_date ? frappe.datetime.str_to_user(frm.doc.vesting_start_date) : "—"}</div>
					</div>
					<div>
						<div class="carry-card-label">Duration</div>
						<div class="carry-vesting-value">${frm.doc.vesting_duration_months ? frm.doc.vesting_duration_months + " months" : "—"}</div>
					</div>
				</div>
			</div>

			<div class="carry-table-wrap">
				<table class="carry-table">
					<thead>
						<tr>
							<th>Date</th>
							<th class="num">Cumulative vesting %</th>
						</tr>
					</thead>
					<tbody>
						${
							schedule.length
								? schedule
										.map(
											(p) => `
							<tr>
								<td>${frappe.datetime.str_to_user(p.date)}</td>
								<td class="num">${p.cumulative_pct.toFixed(2)}</td>
							</tr>`
										)
										.join("")
								: `<tr><td colspan="2" class="carry-empty">Set a start date and duration via "Edit" to generate the schedule.</td></tr>`
						}
					</tbody>
				</table>
			</div>
		</div>
	`);

	wrapper.find('[data-action="edit-vesting"]').on("click", () => open_vesting_edit_dialog(frm));
}

function open_vesting_edit_dialog(frm) {
	let d = new frappe.ui.Dialog({
		title: "Edit vesting schedule",
		fields: [
			{
				fieldname: "vesting_basis",
				fieldtype: "Select",
				options: "Rule (client default)\nCustom schedule",
				label: "Basis",
				default: frm.doc.vesting_basis || "Rule (client default)",
				reqd: 1,
			},
			{
				fieldname: "vesting_start_date",
				fieldtype: "Date",
				label: "Start (first quarter-end)",
				default: frm.doc.vesting_start_date,
				reqd: 1,
			},
			{
				fieldname: "vesting_duration_months",
				fieldtype: "Int",
				label: "Duration (months)",
				default: frm.doc.vesting_duration_months || 60,
				reqd: 1,
				description: "Must divide evenly by 12 - the schedule steps annually from the start date.",
			},
		],
		primary_action_label: "Save",
		primary_action(values) {
			frm.set_value("vesting_basis", values.vesting_basis);
			frm.set_value("vesting_start_date", values.vesting_start_date);
			frm.set_value("vesting_duration_months", cint(values.vesting_duration_months));
			persist_changes(frm);
			d.hide();
		},
	});
	d.show();
}

// =======================================================================
// SECTION 5: "Carry distributions" panel - carry_distributions_html
// Unlike panels 1-4, this data does NOT live in a hidden field on Fund
// Summary - Carry Distribution is a real, standalone DocType (its own
// form, its own native grid for Lines, its own Post button and server-
// side logic in carry_distribution.py). This panel just lists the ones
// linked to this fund. That split is deliberate: posting a distribution
// moves real money, which deserves a proper server-validated document
// rather than another client-only hack. Posting doesn't write anywhere -
// Carry administration's Paid ITD just sums every POSTED distribution's
// lines live (get_paid_totals_by_participant), so this panel and panel 1
// can never drift out of sync with each other.
// =======================================================================
function render_carry_distributions_panel(frm) {
	let wrapper = frm.fields_dict.carry_distributions_html.$wrapper;
	if (!wrapper) return;

	if (frm.is_new()) {
		wrapper.html(`
			<div class="carry-panel">
				<div class="carry-header">
					<div class="carry-toolbar">
						<div class="carry-title">
							<span class="carry-title-main">Carry distributions</span>
							<span class="carry-sep">&middot;</span>
							<span class="carry-muted">Master–detail — events with lines</span>
						</div>
					</div>
				</div>
				<div class="carry-empty" style="padding:16px;">Save this Fund Summary first to track distributions.</div>
			</div>
		`);
		return;
	}

	wrapper.html(`
		<div class="carry-panel">
			<div class="carry-header">
				<div class="carry-toolbar">
					<div class="carry-title">
						<span class="carry-title-main">Carry distributions</span>
						<span class="carry-sep">&middot;</span>
						<span class="carry-muted">Master–detail — events with lines</span>
					</div>
					<div class="carry-actions">
						<button class="btn btn-dark btn-sm" data-action="new-distribution-doc">New distribution</button>
					</div>
				</div>
			</div>
			<div class="carry-table-wrap">
				<table class="carry-table">
					<thead>
						<tr>
							<th>Date</th>
							<th>Stream</th>
							<th class="num">Total amount</th>
							<th class="num">Lines</th>
							<th>Status</th>
							<th></th>
						</tr>
					</thead>
					<tbody class="carry-distributions-tbody">
						<tr><td colspan="6" class="carry-empty">Loading…</td></tr>
					</tbody>
				</table>
			</div>
		</div>
	`);

	wrapper.find('[data-action="new-distribution-doc"]').on("click", () => open_new_distribution_dialog(frm));

	frappe.call({
		method: "frappe.client.get_list",
		args: {
			doctype: "Carry Distribution",
			filters: { fund: frm.doc.name },
			fields: ["name", "date", "stream_type", "deal", "total_amount", "total_lines", "status"],
			order_by: "date desc, creation desc",
			limit_page_length: 0,
		},
	}).then((r) => {
		let rows = (r && r.message) || [];
		let tbody = wrapper.find(".carry-distributions-tbody");
		if (!rows.length) {
			tbody.html(`<tr><td colspan="6" class="carry-empty">No distributions yet. Click "New distribution" to create one.</td></tr>`);
			return;
		}
		tbody.html(
			rows
				.map((r) => {
					let stream_cell = r.stream_type === "Deal" ? `Deal &middot; ${frappe.utils.escape_html(r.deal || "")}` : "Fund carry";
					let status_class = r.status === "Posted" ? "carry-badge-employee" : "carry-badge-pool";
					return `
					<tr>
						<td>${r.date ? frappe.datetime.str_to_user(r.date) : ""}</td>
						<td>${stream_cell}</td>
						<td class="num">${format_money_plain(r.total_amount)}</td>
						<td class="num">${cint(r.total_lines)}</td>
						<td><span class="carry-badge ${status_class}">${frappe.utils.escape_html(r.status || "")}</span></td>
						<td><button class="btn btn-default btn-xs" data-action="view-distribution" data-name="${frappe.utils.escape_html(r.name)}">View</button></td>
					</tr>`;
				})
				.join("")
		);
		tbody.find('[data-action="view-distribution"]').on("click", function () {
			frappe.set_route("Form", "Carry Distribution", $(this).attr("data-name"));
		});
	});
}

// "New distribution" - the rich in-place dialog (not a page navigation):
// pick a date/stream/total, get an auto-split across everyone with a
// current Carry allocation % on that stream, fine-tune Amount/WHT per
// row, see Unallocated/GP retained tie out live, then "Approve and post"
// creates the Carry Distribution AND posts it in one click - no separate
// trip to open the document and click Post Distribution by hand.
async function open_new_distribution_dialog(frm) {
	if (frm.is_new()) {
		frappe.msgprint("Save this Fund Summary first, then come back to create a distribution.");
		return;
	}

	let deals = [];
	try {
		deals = await frappe.db.get_list("Deal", { fields: ["name"], limit_page_length: 0 });
	} catch (e) {
		deals = [];
	}
	let stream_options = ["Fund carry", ...deals.map((dl) => `Deal · ${dl.name}`)];

	let state = { lines: [] };
	let d;

	function parse_stream(value) {
		if (!value || value === "Fund carry") return { stream_type: "Fund", deal: null };
		return { stream_type: "Deal", deal: value.replace(/^Deal · /, "") };
	}

	function recompute_lines() {
		let { stream_type, deal } = parse_stream(d.get_value("stream"));
		let total = flt(d.get_value("total_amount"));
		let alloc_rows = (frm.doc.carry_allocations || []).filter(
			(r) => r.stream_type === stream_type && (stream_type === "Fund" || r.deal === deal) && !r.effective_to
		);

		// Each participant's RAW % of the total - deliberately NOT
		// renormalized against the sum of everyone's % on this stream.
		// If allocations on this stream only add up to, say, 66.9%, that
		// means 33.1% of this stream's carry isn't allocated to anyone
		// (typically GP-retained) - it must stay unallocated below, not
		// get silently spread across the people who do have a %.
		let raw_shares = alloc_rows.map((r) => (flt(r.percent_entitled) / 100) * total);
		let allocated_sum = raw_shares.reduce((a, b) => a + b, 0);

		// Largest-remainder rounding so each line is a whole-currency
		// amount, but the remainder distributed is only enough to make
		// the lines sum to `allocated_sum` (the allocated %'s own total) -
		// never inflated up to the full `total`. The gap between
		// allocated_sum and `total` is exactly what "Unallocated / GP
		// retained" below is supposed to show.
		let floors = raw_shares.map((s) => Math.floor(s));
		let leftover = Math.round(allocated_sum - floors.reduce((a, b) => a + b, 0));
		let by_fraction = raw_shares
			.map((s, i) => ({ i, frac: s - Math.floor(s) }))
			.sort((a, b) => b.frac - a.frac);
		for (let k = 0; k < leftover && floors.length; k++) {
			floors[by_fraction[k % floors.length].i] += 1;
		}

		state.lines = alloc_rows.map((r, i) => ({
			participant: r.participant,
			auto_split: floors[i] || 0,
			amount: floors[i] || 0,
			wht: 0,
		}));

		render_lines_table();
	}

	function render_lines_table() {
		let total = flt(d.get_value("total_amount"));
		let sum_amount = sum(state.lines, "amount");
		let sum_net = state.lines.reduce((t, l) => t + (flt(l.amount) - flt(l.wht)), 0);
		let retained_amount = flt((total - sum_amount).toFixed(2));
		let retained_net = flt((total - sum_net).toFixed(2));
		let any_negative_net = state.lines.some((l) => flt(l.amount) - flt(l.wht) < 0);
		let fmt_retained = (v) => (v === 0 ? "-0" : format_money_plain(v));

		let rows_html = state.lines.length
			? state.lines
					.map(
						(l, i) => `
					<tr>
						<td><span class="carry-link">${frappe.utils.escape_html(l.participant)}</span></td>
						<td class="num carry-muted">${format_money_plain(l.auto_split)}</td>
						<td class="num"><input type="number" step="any" class="form-control input-sm carry-dist-amount" data-i="${i}" value="${l.amount}"></td>
						<td class="num"><input type="number" step="any" class="form-control input-sm carry-dist-wht" data-i="${i}" value="${l.wht}"></td>
						<td class="num carry-remaining">${format_money_plain(flt(l.amount) - flt(l.wht))}</td>
					</tr>`
					)
					.join("")
			: `<tr><td colspan="5" class="carry-empty">No current allocation for this stream yet - add one in Carry allocation first.</td></tr>`;

		d.fields_dict.lines_html.$wrapper.html(`
			<table class="carry-table carry-dist-table">
				<thead>
					<tr>
						<th>Participant</th>
						<th class="num">Auto split</th>
						<th class="num">Amount</th>
						<th class="num">WHT</th>
						<th class="num">Net</th>
					</tr>
				</thead>
				<tbody>
					${rows_html}
					<tr class="carry-total-row">
						<td colspan="2">Unallocated / GP retained</td>
						<td class="num">${fmt_retained(retained_amount)}</td>
						<td></td>
						<td class="num">${fmt_retained(retained_net)}</td>
					</tr>
				</tbody>
			</table>
			<div class="carry-note ${any_negative_net ? "carry-note-warn" : "carry-note-ok"}">
				<span class="carry-note-icon">${any_negative_net ? "&#9888;" : "&#10003;"}</span>
				<span>${
					any_negative_net
						? "One or more lines have WHT greater than Amount - Net would be negative."
						: `Lines + retained tie to ${format_money_plain(total)}`
				}</span>
			</div>
		`);

		d.fields_dict.lines_html.$wrapper.find(".carry-dist-amount").on("change", function () {
			let i = $(this).attr("data-i");
			state.lines[i].amount = flt($(this).val());
			render_lines_table();
		});
		d.fields_dict.lines_html.$wrapper.find(".carry-dist-wht").on("change", function () {
			let i = $(this).attr("data-i");
			state.lines[i].wht = flt($(this).val());
			render_lines_table();
		});
	}

	function submit() {
		let { stream_type, deal } = parse_stream(d.get_value("stream"));
		let total_amount = flt(d.get_value("total_amount"));
		let date = d.get_value("date");

		if (!date || !total_amount) {
			frappe.msgprint("Set a distribution date and total amount first.");
			return;
		}
		if (!state.lines.length) {
			frappe.msgprint("No participants to distribute to - add a current Carry allocation for this stream first.");
			return;
		}

		let btn = d.get_primary_btn();
		btn.prop("disabled", true).text("Posting…");

		// One atomic server call (create + post together) instead of two
		// separate client-side calls passing a whole document object back
		// and forth - simpler args, no doc-serialization edge cases.
		// total_amount is passed through as-is and stored on the document
		// (it's the authorized event size, not necessarily equal to the
		// sum of lines - see carry_distribution.py) so the document and
		// this dialog always agree on what "Total amount" means; Unallocated
		// / GP retained is now a real computed field on the document
		// (unallocated_amount), not just text stuffed into Remarks.
		frappe.call({
			method: "fundops.funds.doctype.carry_distribution.carry_distribution.create_and_post_distribution",
			args: {
				fund: frm.doc.name,
				date: date,
				stream_type: stream_type,
				deal: deal,
				total_amount: total_amount,
				lines: state.lines.map((l) => ({
					participant: l.participant,
					amount: flt(l.amount),
					wht: flt(l.wht),
				})),
			},
		})
			.then(() => {
				frappe.show_alert({ message: "Distribution posted", indicator: "green" });
				d.hide();
				frm.reload_doc();
			})
			.catch((err) => {
				btn.prop("disabled", false).text("Approve and post");
				frappe.msgprint({
					title: "Could not post distribution",
					indicator: "red",
					message: frappe.utils.escape_html((err && err.message) || "Unknown error - check bench logs."),
				});
			});
	}

	d = new frappe.ui.Dialog({
		title: `New distribution — ${frm.doc.fund_name || frm.doc.name}`,
		size: "large",
		fields: [
			{ fieldname: "date", fieldtype: "Date", label: "Distribution date", default: frappe.datetime.get_today(), reqd: 1 },
			{ fieldname: "cb1", fieldtype: "Column Break" },
			{
				fieldname: "stream",
				fieldtype: "Select",
				label: "Carry stream",
				options: stream_options.join("\n"),
				default: stream_options[0],
				reqd: 1,
			},
			{ fieldname: "cb2", fieldtype: "Column Break" },
			{ fieldname: "total_amount", fieldtype: "Currency", label: "Total amount (USD)", reqd: 1 },
			{ fieldname: "sb1", fieldtype: "Section Break" },
			{ fieldname: "lines_html", fieldtype: "HTML" },
		],
		primary_action_label: "Approve and post",
		primary_action: submit,
	});
	d.$wrapper.addClass("carry-distribution-dialog");
	d.set_secondary_action_label("Cancel");
	d.set_secondary_action(() => d.hide());

	d.fields_dict.date.$input.on("change", recompute_lines);
	d.fields_dict.stream.$input.on("change", recompute_lines);
	d.fields_dict.total_amount.$input.on("change", recompute_lines);

	d.show();
	recompute_lines();
}

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
function sum(rows, field) {
	return rows.reduce((total, r) => total + flt(r[field]), 0);
}

// A "stream" is either the Fund itself, or one specific Deal - Carry
// allocation and Carry pool valuation rows are both tagged this same way
// (stream_type "Fund"/"Deal" + deal), so this key is how Carry
// administration matches an allocation row to the pool valuation it
// should be measured against.
function stream_key(row) {
	return row.stream_type === "Deal" ? `Deal:${row.deal}` : "Fund";
}

// True if this Carry allocation row was the one in effect ON the given
// date - i.e. as_of falls inside [effective_from, effective_to] (an open
// effective_to means "still current"). This is deliberately NOT "is this
// row currently open" - a row that's since been superseded still counts
// if as_of falls within ITS window, and a row that's currently open does
// NOT count if as_of is before it even started. This is exactly what the
// effective-dated history in Carry allocation exists for.
function is_allocation_active_as_of(row, as_of) {
	if (!row.effective_from || row.effective_from > as_of) return false;
	if (row.effective_to && row.effective_to < as_of) return false;
	return true;
}

// One entry per stream, taken from the latest Carry pool valuation row
// for that stream dated ON OR BEFORE as_of - a valuation dated after
// as_of hasn't "happened" yet from that date's point of view, and must
// not be allowed to inflate Entitled ITD for an earlier snapshot. All
// local - Carry pool valuations are already loaded on frm.doc, no server
// round-trip needed.
function compute_stream_totals(frm, as_of) {
	let by_stream = {};
	(frm.doc.carry_pool_valuations || []).forEach((r) => {
		if (!r.date || r.date > as_of) return;
		let key = stream_key(r);
		if (!by_stream[key] || r.date > by_stream[key].date) {
			by_stream[key] = {
				date: r.date,
				realised: flt(r.realised),
				total_ci: flt(r.realised) + flt(r.unrealised),
			};
		}
	});
	return by_stream;
}

// Paid ITD has to come from the server: posted Carry Distributions (and
// their Lines) are a separate DocType, not stored on this form, so this
// is the one figure in Carry administration that isn't purely a local
// computation over frm.doc. as_of is passed through so only distributions
// dated on or before that date count (see get_paid_totals_by_participant).
function fetch_paid_totals(frm, as_of) {
	return frappe
		.call({
			method: "fundops.funds.doctype.carry_distribution.carry_distribution.get_paid_totals_by_participant",
			args: { fund: frm.doc.name, as_of: as_of },
		})
		.then((r) => (r && r.message) || {});
}

// Status (Employee/Pool) is read live from each participant's Investor
// record (investor_type) rather than being stored/typed in here.
function fetch_investor_types(participants) {
	if (!participants.length) return Promise.resolve({});
	return frappe.db
		.get_list("Investor", { filters: { name: ["in", participants] }, fields: ["name", "investor_type"], limit_page_length: 0 })
		.then((rows) => {
			let map = {};
			rows.forEach((r) => (map[r.name] = r.investor_type));
			return map;
		});
}

function format_money_plain(value) {
	return format_number(value, null, 0);
}

function parse_csv(text) {
	let lines = text.split(/\r?\n/).filter((l) => l.trim().length);
	let headers = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
	return lines.slice(1).map((line) => {
		let cells = line.split(",");
		let row = {};
		headers.forEach((h, i) => (row[h] = (cells[i] || "").trim()));
		return row;
	});
}

function inject_carry_css() {
	if (document.getElementById("carry-dashboard-style")) return;
	let style = document.createElement("style");
	style.id = "carry-dashboard-style";
	style.innerHTML = `
		.carry-panel {
			border: 1px solid var(--border-color, #d1d8dd);
			border-radius: 10px;
			overflow: hidden;
			background: var(--fg-color, #fff);
			margin-bottom: 12px;
		}
		.carry-header { background: var(--subtle-fg, #f5f6f7); }
		.carry-toolbar {
			display: flex; align-items: center; justify-content: space-between;
			flex-wrap: wrap; gap: 8px;
			padding: 12px 16px;
		}
		.carry-title { font-size: 14px; }
		.carry-title-main { font-weight: 600; }
		.carry-sep { margin: 0 6px; color: var(--text-muted, #8d99a6); }
		.carry-muted { color: var(--text-muted, #8d99a6); }
		.carry-as-of { cursor: pointer; border-bottom: 1px dashed transparent; }
		.carry-as-of:hover { border-bottom-color: var(--text-muted, #8d99a6); }
		.carry-actions .btn { margin-left: 6px; }
		.carry-cards {
			display: grid; grid-template-columns: repeat(5, 1fr);
			border-top: 1px solid var(--border-color, #d1d8dd);
		}
		.carry-card {
			padding: 12px 16px;
			border-right: 1px solid var(--border-color, #d1d8dd);
		}
		.carry-card:last-child { border-right: none; }
		.carry-card-editable { cursor: pointer; }
		.carry-card-editable:hover { background: rgba(0,0,0,0.02); }
		.carry-card-label { font-size: 12px; color: var(--text-muted, #8d99a6); margin-bottom: 6px; }
		.carry-card-value { font-size: 18px; font-weight: 600; }
		.carry-table-wrap { overflow-x: auto; }
		.carry-table { width: 100%; border-collapse: collapse; font-size: 13px; }
		.carry-table th {
			text-align: left; font-weight: 500; color: var(--text-muted, #8d99a6);
			padding: 10px 16px; white-space: nowrap;
		}
		.carry-table td { padding: 10px 16px; border-top: 1px solid var(--border-color, #eef1f3); white-space: nowrap; }
		.carry-table th.num, .carry-table td.num { text-align: right; }
		.carry-row-action-col { width: 24px; }
		.carry-link { color: var(--text-on-gray, #2490ef); cursor: pointer; }
		.carry-link:hover { text-decoration: underline; }
		.carry-badge {
			display: inline-block; padding: 2px 10px; border-radius: 10px; font-size: 12px;
		}
		.carry-badge-employee { background: #e2f4ea; color: #2c9c5b; }
		.carry-badge-pool { background: #eef1f3; color: #6b7785; }
		.carry-at-risk { color: #b5651d; }
		.carry-remaining { font-weight: 600; }
		.carry-total-row td { font-weight: 600; border-top: 2px solid var(--border-color, #d1d8dd); }
		.carry-empty { text-align: center; color: var(--text-muted, #8d99a6); padding: 24px 16px !important; }
		.carry-row-delete {
			cursor: pointer; color: var(--text-muted, #8d99a6); opacity: 0; padding: 0 4px;
		}
		.carry-table tbody tr:hover .carry-row-delete { opacity: 1; }
		.carry-row-delete:hover { color: #e24c4c; }
		.carry-note {
			display: flex; align-items: center; gap: 6px; font-size: 12px;
			color: var(--text-muted, #8d99a6); padding: 10px 16px;
			border-top: 1px solid var(--border-color, #eef1f3);
		}
		.carry-note-icon { color: #2c9c5b; }
		.carry-note-warn .carry-note-icon { color: #d1a000; }
		.carry-actions-with-check { display: flex; align-items: center; gap: 6px; }
		.carry-checkbox-label {
			display: flex; align-items: center; gap: 5px; font-size: 12px;
			color: var(--text-muted, #8d99a6); font-weight: normal; margin: 0 4px 0 0; cursor: pointer;
		}
		.carry-info-note {
			font-size: 12px; color: var(--text-muted, #8d99a6);
			padding: 0 16px 12px 16px; line-height: 1.5;
		}
		.carry-row-closed { opacity: 0.55; }
		.carry-row-closed .carry-link { color: var(--text-muted, #8d99a6); }
		.carry-vesting-form {
			display: grid; grid-template-columns: repeat(3, 1fr);
			border-top: 1px solid var(--border-color, #d1d8dd); padding: 12px 16px; gap: 12px;
		}
		.carry-vesting-value { font-weight: 600; margin-top: 2px; }
		.carry-distribution-dialog .modal-header {
			background: #1e4b44; border-bottom: none;
		}
		.carry-distribution-dialog .modal-title,
		.carry-distribution-dialog .modal-header .btn-modal-close use,
		.carry-distribution-dialog .modal-header .btn-modal-close svg {
			color: #fff; fill: #fff;
		}
		.carry-distribution-dialog .btn-primary {
			background: #1e4b44; border-color: #1e4b44;
		}
		.carry-dist-table input.form-control {
			height: 28px; padding: 2px 8px; text-align: right; display: inline-block; width: 110px;
		}
	`;
	document.head.appendChild(style);
}
