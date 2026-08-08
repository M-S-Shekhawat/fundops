// Copyright (c) 2026, Manohar Singh and contributors
// For license information, please see license.txt

// ============================================================================
// Fund - Carry tab
//
// Five collapsible panels, each a thin UI layer over REAL standalone
// doctypes (Carry Allocation, Carry Pool Valuation, Fund Vesting
// Schedule, Carry Distribution) - nothing here is hidden inside Fund
// itself. Every panel reads via frappe.client.get_list/get and writes
// via frappe.client.insert/set_value, so the exact same records are
// visible/editable from their own doctype's list view too.
//
// Carry Administration (panel 1) is the one exception - it's pure
// computation, no doctype of its own. It calls the same
// funds_ops.funds.carry_utils.get_carry_administration Python function
// that powers the standalone "Carry Administration" Script Report, so
// there's one source of truth for the math, not two copies of it.
// ============================================================================

frappe.ui.form.on("Fund", {
	refresh(frm) {
		inject_carry_css();

		if (frm.doc.name && !frm.is_new()) {
			frm.add_custom_button("Open Full Report", () => {
				frappe.set_route("query-report", "Carry Administration", {
					fund: frm.doc.name,
					as_of_date: frappe.datetime.get_today(),
				});
			});

			render_carry_admin_panel(frm);
			render_carry_allocation_panel(frm);
			render_carry_pool_panel(frm);
			render_vesting_panel(frm);
			render_distributions_panel(frm);
		}
	},
});

// ----------------------------------------------------------------------------
// Cross-panel refresh - any action that mutates data in ANY panel should
// call this instead of re-rendering just its own panel, since Carry
// Administration (panel 1) is computed from all the others and needs to
// reflect changes made anywhere.
// ----------------------------------------------------------------------------

function refresh_all_carry_panels(frm) {
	render_carry_admin_panel(frm);
	render_carry_allocation_panel(frm);
	render_carry_pool_panel(frm);
	render_vesting_panel(frm);
	render_distributions_panel(frm);
}

// ----------------------------------------------------------------------------
// Small helpers shared by every panel
// ----------------------------------------------------------------------------

function get_list(doctype, args) {
	return frappe
		.call({ method: "frappe.client.get_list", args: Object.assign({ doctype }, args) })
		.then((r) => r.message || []);
}

function get_doc(doctype, name) {
	return frappe.call({ method: "frappe.client.get", args: { doctype, name } }).then((r) => r.message);
}

function insert_doc(doc) {
	return frappe.call({ method: "frappe.client.insert", args: { doc } }).then((r) => r.message);
}

function update_doc(doctype, name, values) {
	return frappe
		.call({ method: "frappe.client.set_value", args: { doctype, name, fieldname: values } })
		.then((r) => r.message);
}

function delete_doc(doctype, name) {
	return frappe.call({ method: "frappe.client.delete", args: { doctype, name } });
}

function carry_flt(v) {
	return flt(v || 0);
}

function format_money_plain(value) {
	return format_currency(carry_flt(value), frappe.defaults.get_default("currency"));
}

function status_pill(text) {
	if (!text) return "";
	let cls = "other";
	let t = text.toLowerCase();
	if (t === "gp" || t === "employee") cls = "gp";
	else if (t === "lp") cls = "lp";
	else if (t === "pool") cls = "pool";
	return `<span class="carry-pill ${cls}">${text}</span>`;
}

// ----------------------------------------------------------------------------
// Name resolution - the panels below store/display raw Link ids (Investor /
// Portfolio Company docnames). This resolves them to whatever Title Field
// each doctype has configured (the same field "Show Title in Link Fields"
// uses for normal Link widgets), so hand-rendered rows show names instead
// of ids. Falls back to the raw id if a doctype has no title field, or a
// lookup comes back empty.
// ----------------------------------------------------------------------------

async function get_title_map(doctype, names) {
	let unique = [...new Set((names || []).filter(Boolean))];
	let map = {};
	if (!unique.length) return map;

	await frappe.model.with_doctype(doctype);
	let meta = frappe.get_meta(doctype);
	let title_field = meta && meta.title_field;

	if (!title_field || title_field === "name") {
		unique.forEach((n) => (map[n] = n));
		return map;
	}

	let rows = await get_list(doctype, {
		filters: { name: ["in", unique] },
		fields: ["name", title_field],
		limit_page_length: 0,
	});
	rows.forEach((row) => (map[row.name] = row[title_field] || row.name));
	unique.forEach((n) => {
		if (!map[n]) map[n] = n;
	});
	return map;
}

// ----------------------------------------------------------------------------
// Change/audit history - reads Frappe's built-in Version doctype (requires
// "Track Changes" enabled on the relevant doctype). Shared by every panel
// so there's one dialog implementation, not one per panel.
// ----------------------------------------------------------------------------

function open_history_dialog(doctype, name) {
	let d = new frappe.ui.Dialog({
		title: `History - ${doctype} ${name}`,
		size: "large",
		fields: [{ fieldname: "history_html", fieldtype: "HTML" }],
	});
	d.show();
	d.fields_dict.history_html.$wrapper.html('<div class="carry-empty">Loading...</div>');

	get_list("Version", {
		filters: { ref_doctype: doctype, docname: name },
		fields: ["name", "owner", "creation", "data"],
		order_by: "creation desc",
		limit_page_length: 0,
	}).then((versions) => {
		if (!versions.length) {
			d.fields_dict.history_html.$wrapper.html(
				'<div class="carry-empty">No change history recorded yet - make sure "Track Changes" is enabled on this doctype.</div>'
			);
			return;
		}
		d.fields_dict.history_html.$wrapper.html(versions.map(render_version_entry).join(""));
	});
}

function render_version_entry(v) {
	let parsed = {};
	try {
		parsed = JSON.parse(v.data) || {};
	} catch (e) {
		parsed = {};
	}
	let lines = [];

	(parsed.changed || []).forEach(([field, old_val, new_val]) => {
		lines.push(`<div><b>${field}</b>: ${old_val ?? "-"} &rarr; ${new_val ?? "-"}</div>`);
	});
	(parsed.row_changed || []).forEach((rc) => {
		let [tablefield, idx, , changes] = rc;
		(changes || []).forEach(([field, old_val, new_val]) => {
			lines.push(`<div><b>${tablefield}</b> row ${idx + 1} - <b>${field}</b>: ${old_val ?? "-"} &rarr; ${new_val ?? "-"}</div>`);
		});
	});
	(parsed.added || []).forEach((row) => {
		lines.push(`<div>Row added to <b>${row[0]}</b></div>`);
	});
	(parsed.removed || []).forEach((row) => {
		lines.push(`<div>Row removed from <b>${row[0]}</b></div>`);
	});
	if (!lines.length) lines.push("<div>Record created.</div>");

	return `
		<div class="carry-history-entry">
			<div class="carry-history-meta">${v.owner} &middot; ${frappe.datetime.str_to_user(v.creation)}</div>
			${lines.join("")}
		</div>
	`;
}

// ----------------------------------------------------------------------------
// Collapsible panel shell - every panel is rendered through this so the
// chevron/collapse behaviour and header layout stay consistent. Collapse
// state lives on frm.__carry_collapsed (client-side only, resets on
// reload) so re-rendering a panel (e.g. after Add/Edit/Delete) doesn't
// reset whether it's open or closed.
// ----------------------------------------------------------------------------

function panel_shell(frm, key, title, subtitle, actions_html, body_html) {
	if (!frm.__carry_collapsed) frm.__carry_collapsed = {};
	let collapsed = !!frm.__carry_collapsed[key];
	return `
		<div class="carry-panel">
			<div class="carry-panel-header">
				<div class="carry-panel-title-group">
					<span class="carry-chevron" data-action="toggle-panel" data-key="${key}">${collapsed ? "&#9656;" : "&#9662;"}</span>
					<div>
						<h5 class="carry-panel-title" data-action="toggle-panel" data-key="${key}">${title}</h5>
						${subtitle ? `<div class="carry-panel-subtitle">${subtitle}</div>` : ""}
					</div>
				</div>
				<div class="carry-header-actions">${actions_html || ""}</div>
			</div>
			<div class="carry-panel-body" style="${collapsed ? "display:none;" : ""}">${body_html}</div>
		</div>
	`;
}

function bind_panel_toggle(wrapper, frm, key, render_fn) {
	wrapper.find(`[data-action="toggle-panel"][data-key="${key}"]`).on("click", () => {
		if (!frm.__carry_collapsed) frm.__carry_collapsed = {};
		frm.__carry_collapsed[key] = !frm.__carry_collapsed[key];
		render_fn(frm);
	});
}

// ----------------------------------------------------------------------------
// Pagination - every panel with a row list uses this so a fund with lots of
// history doesn't render hundreds of rows at once. Page number lives on
// frm.__carry_page (client-side only, resets on reload), keyed the same way
// as frm.__carry_collapsed, so paging doesn't reset a panel's open/closed
// state and vice versa.
// ----------------------------------------------------------------------------

const CARRY_PAGE_SIZE = 10;

function paginate_rows(frm, key, rows, page_size) {
	page_size = page_size || CARRY_PAGE_SIZE;
	if (!frm.__carry_page) frm.__carry_page = {};
	let total = rows.length;
	let total_pages = Math.max(1, Math.ceil(total / page_size));
	let page = frm.__carry_page[key] || 1;
	if (page > total_pages) page = total_pages;
	if (page < 1) page = 1;
	frm.__carry_page[key] = page;
	let start = (page - 1) * page_size;
	return { page_rows: rows.slice(start, start + page_size), page, total_pages, total };
}

function pagination_html(key, page, total_pages, total) {
	if (total_pages <= 1) return "";
	return `
		<div class="carry-pagination" data-key="${key}">
			<button class="btn btn-xs btn-default" data-action="prev-page" ${page <= 1 ? "disabled" : ""}>&laquo; Prev</button>
			<span class="carry-pagination-label">Page ${page} of ${total_pages} &middot; ${total} rows</span>
			<button class="btn btn-xs btn-default" data-action="next-page" ${page >= total_pages ? "disabled" : ""}>Next &raquo;</button>
		</div>
	`;
}

function bind_pagination(wrapper, frm, key, render_fn) {
	if (!frm.__carry_page) frm.__carry_page = {};
	wrapper.find(`.carry-pagination[data-key="${key}"] [data-action="prev-page"]`).on("click", () => {
		frm.__carry_page[key] = Math.max(1, (frm.__carry_page[key] || 1) - 1);
		render_fn(frm);
	});
	wrapper.find(`.carry-pagination[data-key="${key}"] [data-action="next-page"]`).on("click", () => {
		frm.__carry_page[key] = (frm.__carry_page[key] || 1) + 1;
		render_fn(frm);
	});
}

function inject_carry_css() {
	if (document.getElementById("carry-tab-style")) return;
	let style = document.createElement("style");
	style.id = "carry-tab-style";
	style.innerHTML = `
		.carry-panel { border: 1px solid #e3e8ec; border-radius: 6px; padding: 12px 16px; margin-bottom: 14px; background: #fff; }
		.carry-panel-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 2px; }
		.carry-panel-title-group { display: flex; gap: 6px; align-items: flex-start; }
		.carry-chevron { cursor: pointer; color: #8fa6b3; font-size: 10px; margin-top: 4px; user-select: none; }
		.carry-panel-title { margin: 0; cursor: pointer; display: inline; font-size: 13.5px; font-weight: 600; color: #2c3e4a; }
		.carry-panel-header .carry-header-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
		.carry-panel-subtitle { font-size: 11px; color: #6f8b9c; margin: 1px 0 10px; max-width: 620px; line-height: 1.4; }
		.carry-panel-subtitle .carry-link { color: #2f7ea6; }
		.carry-panel-body { margin-top: 6px; }
		.carry-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 20px; margin-bottom: 14px; }
		.carry-card .label { font-size: 11px; color: #7a8c96; }
		.carry-card .value { font-size: 16px; font-weight: 700; color: #1f2d35; margin-top: 2px; }
		.carry-table-wrap { overflow-x: auto; }
		.carry-table { width: 100%; min-width: 780px; border-collapse: collapse; font-size: 12px; }
		.carry-table th { padding: 5px 8px; border-bottom: 1px solid #e3e8ec; text-align: left; font-size: 11px; font-weight: 600; color: #6f8b9c; }
		.carry-table td { padding: 5px 8px; border-bottom: 1px solid #eef1f3; text-align: left; color: #2c3e4a; }
		.carry-table tbody tr:hover { background: #f7fafb; }
		.carry-table td.num, .carry-table th.num { text-align: right; }
		.carry-table tfoot td { font-weight: 700; border-top: 1.5px solid #d5dde1; border-bottom: none; color: #1f2d35; }
		.carry-link { cursor: pointer; color: #2f7ea6; text-decoration: none; }
		.carry-link:hover { text-decoration: underline; }
		.carry-row-delete { cursor: pointer; color: #b7c2c8; padding: 0 4px; font-size: 14px; }
		.carry-row-delete:hover { color: #d9534f; }
		.carry-note { background: #fff8e6; border: 1px solid #f3dfa3; border-radius: 5px; padding: 7px 12px; font-size: 11.5px; margin-bottom: 10px; color: #7a5c00; }
		.carry-empty { color: #9aabb3; font-size: 12px; padding: 6px 0; }
		.carry-pill { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 600; }
		.carry-pill.gp { background: #e3f5ea; color: #1c8a4b; }
		.carry-pill.lp { background: #e5f0fb; color: #1b6fc9; }
		.carry-pill.pool { background: #fdece0; color: #c1620f; }
		.carry-pill.other { background: #eef1f3; color: #6f8b9c; }
		.carry-checkbox-label { font-size: 11px; display: flex; align-items: center; gap: 4px; color: #6f8b9c; }
		.carry-panel .btn-xs { font-size: 11px; padding: 3px 10px; border-radius: 4px; }
		.btn-carry-primary { background: #2f7ea6 !important; color: #fff !important; border-color: #2f7ea6 !important; }
		.carry-history-link { font-size: 11px; margin-left: 8px; }
		.carry-history-entry { border-bottom: 1px solid #eef1f3; padding: 8px 0; font-size: 12px; }
		.carry-history-entry:last-child { border-bottom: none; }
		.carry-history-meta { color: #7a8c96; font-size: 11px; margin-bottom: 4px; }
		.carry-history-entry div { margin: 2px 0; color: #2c3e4a; }
		.carry-pagination { display: flex; align-items: center; justify-content: flex-end; gap: 10px; margin-top: 8px; }
		.carry-pagination-label { font-size: 11px; color: #7a8c96; }
	`;
	document.head.appendChild(style);
}

// ----------------------------------------------------------------------------
// XLSX export/import - both the Carry Allocation and Carry Pool Valuation
// panels can download a blank .xlsx template with the right columns, and
// import a filled-in copy back as real rows. Uses SheetJS (loaded from
// cdnjs the first time either is used) entirely in the browser - nothing is
// uploaded to the server until the parsed rows are inserted as real records
// via the normal frappe.client.insert calls.
// ----------------------------------------------------------------------------

let __xlsx_lib_promise = null;

function load_xlsx_lib() {
	if (window.XLSX) return Promise.resolve();
	if (!__xlsx_lib_promise) {
		__xlsx_lib_promise = new Promise((resolve, reject) => {
			let script = document.createElement("script");
			// Served from this app's own bundled assets (see funds_ops/public/js/lib/xlsx.full.min.js)
			// instead of a third-party CDN, so Export/Import don't depend on an
			// outside site being reachable/up.
			script.src = "/assets/funds_ops/js/lib/xlsx.full.min.js";
			script.onload = () => resolve();
			script.onerror = () =>
				reject(
					new Error(
						"Could not load the Excel library from /assets/funds_ops/js/lib/xlsx.full.min.js - make sure that file was placed there and bench build has run."
					)
				);
			document.head.appendChild(script);
		});
	}
	return __xlsx_lib_promise;
}

// Excel date cells come through as JS Date objects (since read_xlsx_rows
// passes cellDates: true) - turn those into plain YYYY-MM-DD strings the
// way every Date field elsewhere in this file expects. Cells typed as plain
// text are passed through as-is (trimmed).
function format_date_cell(v) {
	if (v === undefined || v === null || v === "") return null;
	if (v instanceof Date) {
		// SheetJS (with cellDates: true) builds this Date anchored at UTC
		// midnight for the cell's calendar date - a raw spreadsheet date has
		// no timezone of its own. Reading it back with local getters
		// (getMonth/getDate/getFullYear) shifts the day by one whenever the
		// browser's timezone is behind UTC, so use the UTC getters instead
		// to get back exactly the date the file contains.
		let mm = String(v.getUTCMonth() + 1).padStart(2, "0");
		let dd = String(v.getUTCDate()).padStart(2, "0");
		return `${v.getUTCFullYear()}-${mm}-${dd}`;
	}
	return String(v).trim() || null;
}

async function download_xlsx_template(filename, sheet_name, headers) {
	await load_xlsx_lib();
	let ws = XLSX.utils.aoa_to_sheet([headers]);
	ws["!cols"] = headers.map(() => ({ wch: 20 }));
	let wb = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(wb, ws, sheet_name);
	XLSX.writeFile(wb, filename);
}

async function read_xlsx_rows(file) {
	await load_xlsx_lib();
	let data = await file.arrayBuffer();
	let wb = XLSX.read(data, { type: "array", cellDates: true });
	let sheet = wb.Sheets[wb.SheetNames[0]];
	return XLSX.utils.sheet_to_json(sheet, { defval: "" });
}

// ============================================================================
// PANEL 1: Carry Administration (computed, read-only)
// ============================================================================

async function render_carry_admin_panel(frm) {
	let wrapper = frm.fields_dict.carry_administration.$wrapper;
	if (!wrapper) return;

	if (!frm.__carry_as_of_date) frm.__carry_as_of_date = frappe.datetime.get_today();
	let as_of = frm.__carry_as_of_date;
	let key = "admin";

	wrapper.html(panel_shell(frm, key, "Carry Administration", "Loading...", "", ""));

	let r = await frappe.call({
		method: "funds_ops.funds.carry_utils.get_carry_administration",
		args: { fund: frm.doc.name, as_of_date: as_of },
	});
	let data = r.message || { rows: [], missing_streams: [], total_carried_interest: 0 };
	let rows = data.rows || [];
	let investor_titles = await get_title_map(
		"Investor",
		rows.map((row) => row.participant)
	);

	let total_entitled = rows.reduce((s, row) => s + carry_flt(row.entitled_itd), 0);
	let total_vested = rows.reduce((s, row) => s + carry_flt(row.vested_entitled), 0);
	let total_realised = rows.reduce((s, row) => s + carry_flt(row.realised), 0);
	let total_at_risk = rows.reduce((s, row) => s + carry_flt(row.at_risk), 0);
	let total_paid = rows.reduce((s, row) => s + carry_flt(row.paid_itd), 0);
	let total_remaining = rows.reduce((s, row) => s + carry_flt(row.remaining), 0);

	let cards = [
		["Total Carried Interest", data.total_carried_interest],
		["Allocated (Entitled ITD)", total_entitled],
		["Allocated (Vested)", total_vested],
		["Realised", total_realised],
		["Unallocated / Pools", carry_flt(data.total_carried_interest) - total_entitled],
		["Distributed ITD", total_paid],
	]
		.map(
			([label, value]) => `
			<div class="carry-card">
				<div class="label">${label}</div>
				<div class="value">${format_money_plain(value)}</div>
			</div>`
		)
		.join("");

	let note = data.missing_streams.length
		? `<div class="carry-note">No Carry Pool Valuation found (as of this date) for: ${data.missing_streams.join(
				", "
		  )} - those streams are excluded below until a valuation is added.</div>`
		: "";

	let { page_rows, page, total_pages, total } = paginate_rows(frm, "admin", rows);

	let table_rows = page_rows.length
		? page_rows
				.map(
					(row) => `
			<tr>
				<td><span class="carry-link" data-action="open-investor" data-name="${row.participant}">${investor_titles[row.participant] || row.participant}</span></td>
				<td>${status_pill(row.investor_type === "Pool" ? row.investor_type : row.status)}</td>
				<td class="num">${carry_flt(row.percent_vested).toFixed(2)}%</td>
				<td class="num">${format_money_plain(row.entitled_itd)}</td>
				<td class="num">${format_money_plain(row.vested_entitled)}</td>
				<td class="num">${format_money_plain(row.realised)}</td>
				<td class="num">${format_money_plain(row.at_risk)}</td>
				<td class="num">${format_money_plain(row.paid_itd)}</td>
				<td class="num">${format_money_plain(row.remaining)}</td>
			</tr>`
				)
				.join("")
		: `<tr><td colspan="9" class="carry-empty">No participants with an active Carry Allocation as of this date.</td></tr>`;

	let footer = rows.length
		? `<tfoot><tr>
			<td colspan="3">Total</td>
			<td class="num">${format_money_plain(total_entitled)}</td>
			<td class="num">${format_money_plain(total_vested)}</td>
			<td class="num">${format_money_plain(total_realised)}</td>
			<td class="num">${format_money_plain(total_at_risk)}</td>
			<td class="num">${format_money_plain(total_paid)}</td>
			<td class="num">${format_money_plain(total_remaining)}</td>
		</tr></tfoot>`
		: "";

	let subtitle = `${frm.doc.fund_name || frm.doc.name} &middot; as of <span class="carry-link" data-action="edit-as-of">${frappe.datetime.str_to_user(
		as_of
	)}</span>`;

	let body = `
		<div class="carry-cards">${cards}</div>
		${note}
		<div class="carry-table-wrap"><table class="carry-table">
			<thead><tr>
				<th>Participant</th><th>Status</th><th class="num">% Vested</th><th class="num">Entitled ITD</th>
				<th class="num">Vested Entitled</th><th class="num">Realised</th><th class="num">At Risk</th><th class="num">Paid ITD</th><th class="num">Remaining</th>
			</tr></thead>
			<tbody>${table_rows}</tbody>
			${footer}
		</table></div>
		${pagination_html("admin", page, total_pages, total)}
	`;

	wrapper.html(panel_shell(frm, key, "Carry Administration", subtitle, "", body));
	bind_panel_toggle(wrapper, frm, key, render_carry_admin_panel);
	bind_pagination(wrapper, frm, "admin", render_carry_admin_panel);

	wrapper.find('[data-action="edit-as-of"]').on("click", (e) => {
		e.stopPropagation();
		frappe.prompt(
			{ fieldname: "as_of", fieldtype: "Date", label: "As of", default: frm.__carry_as_of_date },
			(values) => {
				frm.__carry_as_of_date = values.as_of;
				render_carry_admin_panel(frm);
			},
			"Change 'As of' date"
		);
	});

	wrapper.find('[data-action="open-investor"]').on("click", function () {
		frappe.set_route("Form", "Investor", $(this).data("name"));
	});
}

// ============================================================================
// PANEL 2: Carry Allocation
// ============================================================================

async function render_carry_allocation_panel(frm) {
	let wrapper = frm.fields_dict.carry_allocation.$wrapper;
	if (!wrapper) return;
	let key = "allocation";

	let all_rows = await get_list("Carry Allocation", {
		filters: { fund: frm.doc.name },
		fields: [
			"name",
			"participant",
			"stream_type",
			"portfolio_company",
			"percent_entitled",
			"effective_from",
			"effective_to",
			"reason",
		],
		order_by: "effective_from desc",
		limit_page_length: 0,
	});

	let today = frappe.datetime.get_today();
	let rows = all_rows.filter((row) => !row.effective_to || row.effective_to >= today);

	let investor_titles = await get_title_map(
		"Investor",
		rows.map((row) => row.participant)
	);
	let pc_titles = await get_title_map(
		"Portfolio Company",
		rows.map((row) => row.portfolio_company)
	);

	let { page_rows, page, total_pages, total } = paginate_rows(frm, "allocation", rows);

	let body_rows = page_rows.length
		? page_rows
				.map(
					(row) => `
			<tr data-name="${row.name}">
				<td><span class="carry-link" data-action="edit">${investor_titles[row.participant] || row.participant}</span></td>
				<td>${row.stream_type === "Portfolio Company" ? "Portfolio Company - " + (pc_titles[row.portfolio_company] || row.portfolio_company || "") : "Fund carry"}</td>
				<td class="num">${carry_flt(row.percent_entitled).toFixed(2)}%</td>
				<td>${row.effective_from ? frappe.datetime.str_to_user(row.effective_from) : ""}</td>
				<td>${row.effective_to ? frappe.datetime.str_to_user(row.effective_to) : "current"}</td>
				<td>${row.reason || ""}</td>
				<td><span class="carry-link carry-history-link" data-action="history">History</span> <span class="carry-row-delete" data-action="delete">&times;</span></td>
			</tr>`
				)
				.join("")
		: `<tr><td colspan="7" class="carry-empty">No Carry Allocation rows (currently active) yet.</td></tr>`;

	let actions = `
		<button class="btn btn-xs btn-default" data-action="award-pool">Award from pool</button>
		<button class="btn btn-xs btn-default" data-action="export">Export</button>
		<button class="btn btn-xs btn-default" data-action="import">Import</button>
		<button class="btn btn-xs btn-default" data-action="add">+ Add</button>
	`;

	let subtitle =
		"Business date the award/reallocation takes effect (defaults to today; editable). Carry Administration reads this to know which % applies as of any given date.";

	let body = `
		<div class="carry-table-wrap"><table class="carry-table">
			<thead><tr><th>Participant</th><th>Stream</th><th class="num">%</th><th>From</th><th>To</th><th>Reason</th><th></th></tr></thead>
			<tbody>${body_rows}</tbody>
		</table></div>
		${pagination_html("allocation", page, total_pages, total)}
	`;

	wrapper.html(panel_shell(frm, key, "Carry Allocation", subtitle, actions, body));
	bind_panel_toggle(wrapper, frm, key, render_carry_allocation_panel);
	bind_pagination(wrapper, frm, "allocation", render_carry_allocation_panel);

	wrapper.find('[data-action="add"]').on("click", () => open_allocation_dialog(frm));
	wrapper.find('[data-action="award-pool"]').on("click", () => open_award_from_pool_dialog(frm));
	wrapper.find('[data-action="export"]').on("click", () => export_allocation_template(frm));
	wrapper.find('[data-action="import"]').on("click", () => open_allocation_import_dialog(frm));
	wrapper.find('[data-action="edit"]').on("click", function () {
		let name = $(this).closest("tr").data("name");
		open_allocation_dialog(frm, rows.find((row) => row.name === name));
	});
	wrapper.find('[data-action="delete"]').on("click", function () {
		let name = $(this).closest("tr").data("name");
		frappe.confirm("Delete this Carry Allocation row?", () => {
			delete_doc("Carry Allocation", name).then(() => refresh_all_carry_panels(frm));
		});
	});
	wrapper.find('[data-action="history"]').on("click", function () {
		open_history_dialog("Carry Allocation", $(this).closest("tr").data("name"));
	});
}

// Sums percent_entitled across every currently-active Carry Allocation row
// on this fund - ACROSS ALL STREAMS (Fund carry + every Portfolio Company
// combined), since the 100% cap applies fund-wide, not per stream.
// Optionally excludes some rows by name (used when editing a row, so it
// isn't counted twice against itself).
async function get_active_fund_total(frm, exclude_names) {
	let rows = await get_list("Carry Allocation", {
		filters: { fund: frm.doc.name },
		fields: ["name", "percent_entitled", "effective_from", "effective_to"],
		limit_page_length: 0,
	});
	let as_of = frappe.datetime.get_today();
	rows = rows.filter((row) => !row.effective_to || row.effective_to >= as_of);
	if (exclude_names && exclude_names.length) {
		rows = rows.filter((row) => !exclude_names.includes(row.name));
	}
	return rows.reduce((sum, row) => sum + carry_flt(row.percent_entitled), 0);
}

function open_allocation_dialog(frm, existing) {
	let d = new frappe.ui.Dialog({
		title: existing ? "Edit Carry Allocation" : "New Carry Allocation",
		fields: [
			{ fieldname: "participant", fieldtype: "Link", options: "Investor", label: "Participant", reqd: 1 },
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nPortfolio Company",
				label: "Stream Type",
				reqd: 1,
				default: "Fund",
			},
			{
				fieldname: "portfolio_company",
				fieldtype: "Link",
				options: "Portfolio Company",
				label: "Portfolio Company",
				depends_on: 'eval:doc.stream_type=="Portfolio Company"',
				mandatory_depends_on: 'eval:doc.stream_type=="Portfolio Company"',
			},
			{ fieldname: "percent_entitled", fieldtype: "Percent", label: "Percent Entitled", reqd: 1 },
			{ fieldname: "effective_from", fieldtype: "Date", label: "Effective From", reqd: 1 },
			{ fieldname: "effective_to", fieldtype: "Date", label: "Effective To" },
			{
				fieldname: "reason",
				fieldtype: "Select",
				options: "Initial award\nDeal award\nPool award\nAmendment\nOther",
				label: "Reason",
			},
		],
		primary_action_label: existing ? "Save" : "Add",
		async primary_action(values) {
			let exclude_names = existing ? [existing.name] : [];
			let other_total = await get_active_fund_total(frm, exclude_names);
			let new_total = other_total + carry_flt(values.percent_entitled);
			if (new_total > 100) {
				frappe.msgprint(
					`This would take the total allocated % across the whole fund to ${new_total.toFixed(
						2
					)}% - it can't exceed 100%. Currently allocated (excluding this row): ${other_total.toFixed(2)}%.`
				);
				return;
			}
			let action = existing
				? update_doc("Carry Allocation", existing.name, values)
				: insert_doc(Object.assign({ doctype: "Carry Allocation", fund: frm.doc.name }, values));
			action.then(() => {
				d.hide();
				refresh_all_carry_panels(frm);
			});
		},
	});
	if (existing) d.set_values(existing);
	d.show();
}

// ---- Award from Pool ----
//
// Moves a slice of % from the pool's own Carry Allocation on a stream to
// any investor (existing participant or brand new one). If the awardee
// already has an active row on that same stream, that row's percentage is
// increased by the awarded amount (e.g. 15% + 2% = 17%). If not, a new
// Carry Allocation row is created for them. Either way the pool's own row
// is reduced by the same amount, since the % is coming FROM the pool.

async function open_award_from_pool_dialog(frm) {
	// Only offer pools that actually have Pool Member rows linking to them -
	// not every Investor with investor_type = Pool, since an empty pool has
	// nothing to award from.
	let pool_member_rows = await get_list("Pool Member", { fields: ["pool"], limit_page_length: 0 });
	let pool_ids = [...new Set(pool_member_rows.map((row) => row.pool).filter(Boolean))];
	if (!pool_ids.length) {
		frappe.msgprint(
			"No pools have members yet - add Pool Member rows (via the Pool's own Investor record) before awarding from a pool."
		);
		return;
	}

	let state = { poolRow: null, awardeeRow: null };

	let d = new frappe.ui.Dialog({
		title: "Award from Pool",
		size: "large",
		fields: [
			{
				fieldname: "pool",
				fieldtype: "Link",
				options: "Investor",
				label: "Pool",
				reqd: 1,
				get_query: () => ({ filters: { name: ["in", pool_ids] } }),
				onchange: () => refresh_preview(),
			},
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nPortfolio Company",
				label: "Stream Type",
				reqd: 1,
				default: "Fund",
				onchange: () => refresh_preview(),
			},
			{
				fieldname: "portfolio_company",
				fieldtype: "Link",
				options: "Portfolio Company",
				label: "Portfolio Company",
				depends_on: 'eval:doc.stream_type=="Portfolio Company"',
				mandatory_depends_on: 'eval:doc.stream_type=="Portfolio Company"',
				onchange: () => refresh_preview(),
			},
			{
				fieldname: "awardee",
				fieldtype: "Link",
				options: "Investor",
				label: "Award To",
				reqd: 1,
				description: "Any investor - an existing pool member, someone with an existing %, or a brand new participant.",
				get_query: () => ({ filters: { name: ["!=", d.get_value("pool") || ""] } }),
				onchange: () => refresh_preview(),
			},
			{
				fieldname: "percent_to_award",
				fieldtype: "Percent",
				label: "Percent to Award (taken from the Pool's own %)",
				reqd: 1,
				onchange: () => refresh_preview(),
			},
			{
				fieldname: "effective_from",
				fieldtype: "Date",
				label: "Effective From (only used if Award To has no active % on this stream yet)",
				reqd: 1,
				default: frappe.datetime.get_today(),
			},
			{ fieldname: "preview_sb", fieldtype: "Section Break", label: "Preview" },
			{ fieldname: "preview_html", fieldtype: "HTML" },
		],
		primary_action_label: "Award",
		async primary_action() {
			let values = d.get_values();
			if (!values) return;

			if (!state.poolRow) {
				frappe.msgprint("This pool has no active Carry Allocation % on this stream yet - give it one first, then award from it.");
				return;
			}

			let award = carry_flt(values.percent_to_award);
			let current_pool_percent = carry_flt(state.poolRow.percent_entitled);
			let resulting_pool_percent = current_pool_percent - award;
			if (resulting_pool_percent < 0) {
				frappe.msgprint(`The pool only has ${current_pool_percent.toFixed(2)}% on this stream - can't award ${award.toFixed(2)}%.`);
				return;
			}

			await update_doc("Carry Allocation", state.poolRow.name, { percent_entitled: resulting_pool_percent });

			if (state.awardeeRow) {
				let resulting_awardee_percent = carry_flt(state.awardeeRow.percent_entitled) + award;
				await update_doc("Carry Allocation", state.awardeeRow.name, {
					percent_entitled: resulting_awardee_percent,
					reason: "Pool award",
				});
			} else {
				await insert_doc({
					doctype: "Carry Allocation",
					fund: frm.doc.name,
					participant: values.awardee,
					stream_type: values.stream_type,
					portfolio_company: values.portfolio_company,
					percent_entitled: award,
					effective_from: values.effective_from,
					reason: "Pool award",
				});
			}

			d.hide();
			frappe.show_alert({ message: "Awarded from pool.", indicator: "green" });
			refresh_all_carry_panels(frm);
		},
	});

	async function refresh_preview() {
		let values = d.get_values(true) || {};
		let wrap = d.fields_dict.preview_html.$wrapper;
		state.poolRow = null;
		state.awardeeRow = null;

		if (!values.pool || !values.awardee || !values.percent_to_award) {
			wrap.html("");
			return;
		}
		if (values.stream_type === "Portfolio Company" && !values.portfolio_company) {
			wrap.html("");
			return;
		}

		let as_of = frappe.datetime.get_today();
		let rows = await get_list("Carry Allocation", {
			filters: {
				fund: frm.doc.name,
				stream_type: values.stream_type,
				participant: ["in", [values.pool, values.awardee]],
			},
			fields: ["name", "participant", "portfolio_company", "percent_entitled", "effective_from", "effective_to"],
			limit_page_length: 0,
		});
		if (values.stream_type === "Portfolio Company") {
			rows = rows.filter((row) => row.portfolio_company === values.portfolio_company);
		}
		let active_rows = rows.filter((row) => !row.effective_to || row.effective_to >= as_of);
		state.poolRow = active_rows.find((row) => row.participant === values.pool) || null;
		state.awardeeRow = active_rows.find((row) => row.participant === values.awardee) || null;

		let current_pool_percent = state.poolRow ? carry_flt(state.poolRow.percent_entitled) : 0;
		let current_awardee_percent = state.awardeeRow ? carry_flt(state.awardeeRow.percent_entitled) : 0;
		let award = carry_flt(values.percent_to_award);
		let resulting_pool_percent = current_pool_percent - award;
		let resulting_awardee_percent = current_awardee_percent + award;

		let titles = await get_title_map("Investor", [values.pool, values.awardee]);

		let warning = !state.poolRow
			? `<div class="carry-note">This pool has no active % on this stream yet - it needs one before you can award from it.</div>`
			: resulting_pool_percent < 0
			? `<div class="carry-note">The pool only has ${current_pool_percent.toFixed(2)}% available on this stream.</div>`
			: "";

		wrap.html(`
			${warning}
			<div class="carry-table-wrap"><table class="carry-table">
				<thead><tr><th></th><th class="num">Current %</th><th class="num">After award</th></tr></thead>
				<tbody>
					<tr><td>Pool - ${titles[values.pool] || values.pool}</td><td class="num">${current_pool_percent.toFixed(2)}%</td><td class="num">${resulting_pool_percent.toFixed(2)}%</td></tr>
					<tr><td>${state.awardeeRow ? "" : "(new) "}${titles[values.awardee] || values.awardee}</td><td class="num">${current_awardee_percent.toFixed(2)}%</td><td class="num">${resulting_awardee_percent.toFixed(2)}%</td></tr>
				</tbody>
			</table></div>
		`);
	}

	d.show();
}

// ---- Export a blank .xlsx template / Import a filled-in one ----

function export_allocation_template(frm) {
	download_xlsx_template(
		`Carry_Allocation_Template_${frm.doc.name}.xlsx`,
		"Carry Allocation",
		["Participant", "Stream Type", "Portfolio Company", "Percent Entitled", "Effective From", "Effective To", "Reason"]
	);
}

function normalize_allocation_import_row(r) {
	let participant = String(r["Participant"] || "").trim();
	if (!participant) return null;
	return {
		participant,
		stream_type: String(r["Stream Type"] || "Fund").trim() || "Fund",
		portfolio_company: String(r["Portfolio Company"] || "").trim() || null,
		percent_entitled: carry_flt(r["Percent Entitled"]),
		effective_from: format_date_cell(r["Effective From"]) || frappe.datetime.get_today(),
		effective_to: format_date_cell(r["Effective To"]),
		reason: String(r["Reason"] || "").trim() || null,
	};
}

function open_allocation_import_dialog(frm) {
	let parsed_rows = [];

	let d = new frappe.ui.Dialog({
		title: "Import Carry Allocation",
		size: "large",
		fields: [
			{ fieldname: "file_html", fieldtype: "HTML" },
			{ fieldname: "preview_sb", fieldtype: "Section Break", label: "Preview" },
			{ fieldname: "preview_html", fieldtype: "HTML" },
		],
		primary_action_label: "Import",
		async primary_action() {
			if (!parsed_rows.length) {
				frappe.msgprint("Choose a filled-in .xlsx file first - use Export to get a blank template with the right columns.");
				return;
			}
			let other_total = await get_active_fund_total(frm, []);
			let import_total = parsed_rows.reduce((sum, row) => sum + carry_flt(row.percent_entitled), 0);
			let new_total = other_total + import_total;
			if (new_total > 100) {
				frappe.msgprint(
					`Importing these ${parsed_rows.length} row(s) would take the total allocated % across the whole fund to ${new_total.toFixed(
						2
					)}% - it can't exceed 100%. Fix the file and try again. Currently allocated: ${other_total.toFixed(2)}%.`
				);
				return;
			}
			for (let row of parsed_rows) {
				await insert_doc(Object.assign({ doctype: "Carry Allocation", fund: frm.doc.name }, row));
			}
			d.hide();
			frappe.show_alert({ message: `Imported ${parsed_rows.length} row(s).`, indicator: "green" });
			refresh_all_carry_panels(frm);
		},
	});

	d.fields_dict.file_html.$wrapper.html(`
		<input type="file" accept=".xlsx,.xls" class="carry-file-input" />
		<div class="carry-empty" style="margin-top:6px;">Use Export to get a blank template with the right columns, fill in rows in Excel, then choose the saved file here.</div>
	`);

	d.fields_dict.file_html.$wrapper.find(".carry-file-input").on("change", async function (e) {
		let file = e.target.files[0];
		if (!file) return;
		let raw_rows = await read_xlsx_rows(file);
		parsed_rows = raw_rows.map(normalize_allocation_import_row).filter(Boolean);
		render_preview();
	});

	function render_preview() {
		let wrap = d.fields_dict.preview_html.$wrapper;
		if (!parsed_rows.length) {
			wrap.html(
				'<div class="carry-empty">No valid rows found - check the Participant column is filled in and the headers match the exported template.</div>'
			);
			return;
		}
		wrap.html(`
			<div class="carry-table-wrap"><table class="carry-table">
				<thead><tr><th>Participant</th><th>Stream</th><th class="num">%</th><th>From</th><th>To</th><th>Reason</th></tr></thead>
				<tbody>${parsed_rows
					.map(
						(row) => `
					<tr>
						<td>${row.participant}</td>
						<td>${row.stream_type === "Portfolio Company" ? "Portfolio Company - " + (row.portfolio_company || "") : "Fund carry"}</td>
						<td class="num">${carry_flt(row.percent_entitled).toFixed(2)}%</td>
						<td>${row.effective_from || ""}</td>
						<td>${row.effective_to || ""}</td>
						<td>${row.reason || ""}</td>
					</tr>`
					)
					.join("")}</tbody>
			</table></div>
		`);
	}

	d.show();
}

// ============================================================================
// PANEL 3: Carry Pool Valuation
// ============================================================================

async function render_carry_pool_panel(frm) {
	let wrapper = frm.fields_dict.carry_pool_valuation.$wrapper;
	if (!wrapper) return;
	let key = "pool";

	let rows = await get_list("Carry Pool Valuation", {
		filters: { fund: frm.doc.name },
		fields: ["name", "date", "stream_type", "portfolio_company", "realised", "unrealised", "total_ci"],
		order_by: "date desc",
		limit_page_length: 0,
	});

	let pc_titles = await get_title_map(
		"Portfolio Company",
		rows.map((row) => row.portfolio_company)
	);

	let { page_rows, page, total_pages, total } = paginate_rows(frm, "pool", rows);

	let body_rows = page_rows.length
		? page_rows
				.map(
					(row) => `
			<tr data-name="${row.name}">
				<td><span class="carry-link" data-action="edit">${frappe.datetime.str_to_user(row.date)}</span></td>
				<td>${row.stream_type === "Portfolio Company" ? "Portfolio Company - " + (pc_titles[row.portfolio_company] || row.portfolio_company || "") : "Fund carry"}</td>
				<td class="num">${format_money_plain(row.realised)}</td>
				<td class="num">${format_money_plain(row.unrealised)}</td>
				<td class="num">${format_money_plain(row.total_ci)}</td>
				<td><span class="carry-link carry-history-link" data-action="history">History</span> <span class="carry-row-delete" data-action="delete">&times;</span></td>
			</tr>`
				)
				.join("")
		: `<tr><td colspan="6" class="carry-empty">No Carry Pool Valuation rows yet.</td></tr>`;

	let actions = `
		<button class="btn btn-xs btn-default" data-action="export">Export</button>
		<button class="btn btn-xs btn-default" data-action="import">Import</button>
		<button class="btn btn-xs btn-default" data-action="add">+ Add</button>
	`;

	let body = `
		<div class="carry-table-wrap"><table class="carry-table">
			<thead><tr><th>Date</th><th>Stream</th><th class="num">Realised</th><th class="num">Unrealised</th><th class="num">Total CI</th><th></th></tr></thead>
			<tbody>${body_rows}</tbody>
		</table></div>
		${pagination_html("pool", page, total_pages, total)}
	`;

	wrapper.html(panel_shell(frm, key, "Carry Pool Valuation", "Grid - cumulative snapshot per date per stream", actions, body));
	bind_panel_toggle(wrapper, frm, key, render_carry_pool_panel);
	bind_pagination(wrapper, frm, "pool", render_carry_pool_panel);

	wrapper.find('[data-action="add"]').on("click", () => open_pool_dialog(frm));
	wrapper.find('[data-action="export"]').on("click", () => export_pool_template(frm));
	wrapper.find('[data-action="import"]').on("click", () => open_pool_import_dialog(frm));
	wrapper.find('[data-action="edit"]').on("click", function () {
		let name = $(this).closest("tr").data("name");
		open_pool_dialog(frm, rows.find((row) => row.name === name));
	});
	wrapper.find('[data-action="delete"]').on("click", function () {
		let name = $(this).closest("tr").data("name");
		frappe.confirm("Delete this Carry Pool Valuation row?", () => {
			delete_doc("Carry Pool Valuation", name).then(() => refresh_all_carry_panels(frm));
		});
	});
	wrapper.find('[data-action="history"]').on("click", function () {
		open_history_dialog("Carry Pool Valuation", $(this).closest("tr").data("name"));
	});
}

function open_pool_dialog(frm, existing) {
	let d = new frappe.ui.Dialog({
		title: existing ? "Edit Carry Pool Valuation" : "New Carry Pool Valuation",
		fields: [
			{ fieldname: "date", fieldtype: "Date", label: "Date", reqd: 1 },
			{
				fieldname: "stream_type",
				fieldtype: "Select",
				options: "Fund\nPortfolio Company",
				label: "Stream Type",
				reqd: 1,
				default: "Fund",
			},
			{
				fieldname: "portfolio_company",
				fieldtype: "Link",
				options: "Portfolio Company",
				label: "Portfolio Company",
				depends_on: 'eval:doc.stream_type=="Portfolio Company"',
				mandatory_depends_on: 'eval:doc.stream_type=="Portfolio Company"',
			},
			{ fieldname: "realised", fieldtype: "Currency", label: "Realised" },
			{ fieldname: "unrealised", fieldtype: "Currency", label: "Unrealised" },
		],
		primary_action_label: existing ? "Save" : "Add",
		primary_action(values) {
			let action = existing
				? update_doc("Carry Pool Valuation", existing.name, values)
				: insert_doc(Object.assign({ doctype: "Carry Pool Valuation", fund: frm.doc.name }, values));
			action.then(() => {
				d.hide();
				refresh_all_carry_panels(frm);
			});
		},
	});
	if (existing) d.set_values(existing);
	d.show();
}

function export_pool_template(frm) {
	download_xlsx_template(`Carry_Pool_Valuation_Template_${frm.doc.name}.xlsx`, "Carry Pool Valuation", [
		"Date",
		"Stream Type",
		"Portfolio Company",
		"Realised",
		"Unrealised",
	]);
}

function normalize_pool_import_row(r) {
	let date = format_date_cell(r["Date"]);
	if (!date) return null;
	return {
		date,
		stream_type: String(r["Stream Type"] || "Fund").trim() || "Fund",
		portfolio_company: String(r["Portfolio Company"] || "").trim() || null,
		realised: carry_flt(r["Realised"]),
		unrealised: carry_flt(r["Unrealised"]),
	};
}

function open_pool_import_dialog(frm) {
	let parsed_rows = [];

	let d = new frappe.ui.Dialog({
		title: "Import Carry Pool Valuation",
		size: "large",
		fields: [
			{ fieldname: "file_html", fieldtype: "HTML" },
			{ fieldname: "preview_sb", fieldtype: "Section Break", label: "Preview" },
			{ fieldname: "preview_html", fieldtype: "HTML" },
		],
		primary_action_label: "Import",
		async primary_action() {
			if (!parsed_rows.length) {
				frappe.msgprint("Choose a filled-in .xlsx file first - use Export to get a blank template with the right columns.");
				return;
			}
			for (let row of parsed_rows) {
				await insert_doc(Object.assign({ doctype: "Carry Pool Valuation", fund: frm.doc.name }, row));
			}
			d.hide();
			frappe.show_alert({ message: `Imported ${parsed_rows.length} row(s).`, indicator: "green" });
			refresh_all_carry_panels(frm);
		},
	});

	d.fields_dict.file_html.$wrapper.html(`
		<input type="file" accept=".xlsx,.xls" class="carry-file-input" />
		<div class="carry-empty" style="margin-top:6px;">Use Export to get a blank template with the right columns, fill in rows in Excel, then choose the saved file here.</div>
	`);

	d.fields_dict.file_html.$wrapper.find(".carry-file-input").on("change", async function (e) {
		let file = e.target.files[0];
		if (!file) return;
		let raw_rows = await read_xlsx_rows(file);
		parsed_rows = raw_rows.map(normalize_pool_import_row).filter(Boolean);
		render_preview();
	});

	function render_preview() {
		let wrap = d.fields_dict.preview_html.$wrapper;
		if (!parsed_rows.length) {
			wrap.html(
				'<div class="carry-empty">No valid rows found - check the Date column is filled in and the headers match the exported template.</div>'
			);
			return;
		}
		wrap.html(`
			<div class="carry-table-wrap"><table class="carry-table">
				<thead><tr><th>Date</th><th>Stream</th><th class="num">Realised</th><th class="num">Unrealised</th></tr></thead>
				<tbody>${parsed_rows
					.map(
						(row) => `
					<tr>
						<td>${row.date || ""}</td>
						<td>${row.stream_type === "Portfolio Company" ? "Portfolio Company - " + (row.portfolio_company || "") : "Fund carry"}</td>
						<td class="num">${format_money_plain(row.realised)}</td>
						<td class="num">${format_money_plain(row.unrealised)}</td>
					</tr>`
					)
					.join("")}</tbody>
			</table></div>
		`);
	}

	d.show();
}

// ============================================================================
// PANEL 4: Fund Vesting Schedule (usually one record per fund)
// ============================================================================

async function render_vesting_panel(frm) {
	let wrapper = frm.fields_dict.fund_vesting_schedule.$wrapper;
	if (!wrapper) return;
	let key = "vesting";

	let rows = await get_list("Fund Vesting Schedule", {
		filters: { fund: frm.doc.name },
		fields: ["name", "vesting_basis", "vesting_start_date", "vesting_duration_months"],
		limit_page_length: 1,
	});
	let existing = rows[0];

	if (!existing) {
		let body = `<div class="carry-empty">No vesting schedule set up yet.</div>`;
		wrapper.html(
			panel_shell(frm, key, "Fund Vesting Schedule", "Form + grid - rule or milestone-based straight-line", '<button class="btn btn-xs btn-default" data-action="edit">+ Add</button>', body)
		);
		bind_panel_toggle(wrapper, frm, key, render_vesting_panel);
		wrapper.find('[data-action="edit"]').on("click", () => open_vesting_dialog(frm, existing));
		return;
	}

	let preview =
		(
			await frappe.call({
				method: "funds_ops.funds.carry_utils.get_vesting_preview",
				args: { fund: frm.doc.name },
			})
		).message || [];

	let basis_summary =
		existing.vesting_basis === "Rule (client default)"
			? `Rule (client default) &middot; start ${frappe.datetime.str_to_user(
					existing.vesting_start_date
			  )} &middot; ${existing.vesting_duration_months}-month straight-line`
			: `Custom schedule`;

	let { page_rows, page, total_pages, total } = paginate_rows(frm, "vesting", preview);

	let preview_rows = page_rows.length
		? page_rows
				.map(
					(row) => `
			<tr><td>${frappe.datetime.str_to_user(row.date)}</td><td class="num">${carry_flt(row.cumulative_percent).toFixed(2)}%</td></tr>`
				)
				.join("")
		: `<tr><td colspan="2" class="carry-empty">No preview available.</td></tr>`;

	let body = `
		<div class="carry-table-wrap"><table class="carry-table">
			<thead><tr><th>Date</th><th class="num">Cumulative %</th></tr></thead>
			<tbody>${preview_rows}</tbody>
		</table></div>
		${pagination_html("vesting", page, total_pages, total)}
	`;

	wrapper.html(
		panel_shell(
			frm,
			key,
			"Fund Vesting Schedule",
			basis_summary,
			'<button class="btn btn-xs btn-default" data-action="edit">Edit</button> <span class="carry-link carry-history-link" data-action="history">History</span>',
			body
		)
	);
	bind_panel_toggle(wrapper, frm, key, render_vesting_panel);
	bind_pagination(wrapper, frm, "vesting", render_vesting_panel);
	wrapper.find('[data-action="edit"]').on("click", () => open_vesting_dialog(frm, existing));
	wrapper.find('[data-action="history"]').on("click", () => open_history_dialog("Fund Vesting Schedule", existing.name));
}

function open_vesting_dialog(frm, existing) {
	if (existing && existing.vesting_basis === "Custom schedule") {
		frappe.set_route("Form", "Fund Vesting Schedule", existing.name);
		return;
	}
	let d = new frappe.ui.Dialog({
		title: existing ? "Edit Fund Vesting Schedule" : "New Fund Vesting Schedule",
		fields: [
			{
				fieldname: "vesting_basis",
				fieldtype: "Select",
				options: "Rule (client default)\nCustom schedule",
				label: "Vesting Basis",
				reqd: 1,
				default: "Rule (client default)",
			},
			{ fieldname: "vesting_start_date", fieldtype: "Date", label: "Vesting Start Date", reqd: 1 },
			{
				fieldname: "vesting_duration_months",
				fieldtype: "Int",
				label: "Vesting Duration Months",
				default: 60,
				depends_on: 'eval:doc.vesting_basis=="Rule (client default)"',
			},
		],
		primary_action_label: existing ? "Save" : "Add",
		primary_action(values) {
			if (values.vesting_basis === "Custom schedule" && !existing) {
				frappe.msgprint(
					"Created with basis = Custom schedule. Open the full record next to add Milestones (each is a date + cumulative % vested)."
				);
			}
			let action = existing
				? update_doc("Fund Vesting Schedule", existing.name, values)
				: insert_doc(Object.assign({ doctype: "Fund Vesting Schedule", fund: frm.doc.name }, values));
			action.then(() => {
				d.hide();
				refresh_all_carry_panels(frm);
			});
		},
	});
	if (existing) d.set_values(existing);
	d.show();
}

// ============================================================================
// PANEL 5: Carry Distributions (list only)
// ============================================================================

async function render_distributions_panel(frm) {
	let wrapper = frm.fields_dict.carry_distributions.$wrapper;
	if (!wrapper) return;
	let key = "distributions";

	let rows = await get_list("Carry Distribution", {
		filters: { fund: frm.doc.name },
		fields: ["name", "date", "stream_type", "portfolio_company", "total_amount", "status"],
		order_by: "date desc",
		limit_page_length: 0,
	});

	let line_counts = {};
	if (rows.length) {
		line_counts =
			(
				await frappe.call({
					method: "funds_ops.funds.carry_utils.get_distribution_line_counts",
					args: { names: rows.map((row) => row.name) },
				})
			).message || {};
	}

	let pc_titles = await get_title_map(
		"Portfolio Company",
		rows.map((row) => row.portfolio_company)
	);

	let { page_rows, page, total_pages, total } = paginate_rows(frm, "distributions", rows);

	let body_rows = page_rows.length
		? page_rows
				.map(
					(row) => `
			<tr data-name="${row.name}">
				<td>${frappe.datetime.str_to_user(row.date)}</td>
				<td>${row.stream_type === "Portfolio Company" ? "Portfolio Company - " + (pc_titles[row.portfolio_company] || row.portfolio_company || "") : "Fund carry"}</td>
				<td class="num">${format_money_plain(row.total_amount)}</td>
				<td class="num">${line_counts[row.name] || 0}</td>
				<td>${status_pill(row.status)}</td>
				<td><button class="btn btn-xs btn-default" data-action="open">View</button> <span class="carry-link carry-history-link" data-action="history">History</span></td>
			</tr>`
				)
				.join("")
		: `<tr><td colspan="6" class="carry-empty">No Carry Distributions yet.</td></tr>`;

	let body = `
		<div class="carry-table-wrap"><table class="carry-table">
			<thead><tr><th>Date</th><th>Stream</th><th class="num">Total amount</th><th class="num">Lines</th><th>Status</th><th></th></tr></thead>
			<tbody>${body_rows}</tbody>
		</table></div>
		${pagination_html("distributions", page, total_pages, total)}
	`;

	wrapper.html(
		panel_shell(frm, key, "Carry Distributions", "Master-detail - events with lines", '<button class="btn btn-xs btn-default" data-action="new">New Distribution</button>', body)
	);
	bind_panel_toggle(wrapper, frm, key, render_distributions_panel);
	bind_pagination(wrapper, frm, "distributions", render_distributions_panel);

	wrapper.find('[data-action="new"]').on("click", () => {
		frappe.new_doc("Carry Distribution", { fund: frm.doc.name });
	});
	wrapper.find('[data-action="open"]').on("click", function () {
		let name = $(this).closest("tr").data("name");
		frappe.set_route("Form", "Carry Distribution", name);
	});
	wrapper.find('[data-action="history"]').on("click", function () {
		open_history_dialog("Carry Distribution", $(this).closest("tr").data("name"));
	});
}
