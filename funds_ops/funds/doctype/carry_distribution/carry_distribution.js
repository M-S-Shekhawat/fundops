// Copyright (c) 2026, Manohar Singh and contributors
// For license information, please see license.txt

// Auto-splits Total Amount across every participant with a currently
// active Carry Allocation % on this stream, using
// funds_ops.funds.carry_utils.get_allocation_split (same math as the
// Carry Administration report/panel - one function, not duplicated
// logic). Runs whenever Fund / Stream Type / Portfolio Company / Total
// Amount / Date change, and is also available as an explicit button in
// case Carry Allocation changed after these fields were already filled.
// Existing WHT values are preserved per participant across a re-split
// where the participant still appears.

frappe.ui.form.on("Carry Distribution", {
	refresh(frm) {
		if (frm.doc.docstatus === 0) {
			frm.add_custom_button("Recalculate Split", () => auto_split_lines(frm));
		}
	},
	fund(frm) {
		maybe_auto_split(frm);
	},
	stream_type(frm) {
		maybe_auto_split(frm);
	},
	portfolio_company(frm) {
		maybe_auto_split(frm);
	},
	total_amount(frm) {
		maybe_auto_split(frm);
	},
	date(frm) {
		maybe_auto_split(frm);
	},
});

function maybe_auto_split(frm) {
	if (!frm.doc.fund || !frm.doc.stream_type || !frm.doc.total_amount) return;
	if (frm.doc.stream_type === "Portfolio Company" && !frm.doc.portfolio_company) return;
	auto_split_lines(frm);
}

function auto_split_lines(frm) {
	if (!frm.doc.fund || !frm.doc.stream_type || !frm.doc.total_amount) {
		frappe.show_alert({ message: "Set Fund, Stream Type and Total Amount first.", indicator: "orange" });
		return;
	}

	frappe
		.call({
			method: "funds_ops.funds.carry_utils.get_allocation_split",
			args: {
				fund: frm.doc.fund,
				stream_type: frm.doc.stream_type,
				portfolio_company: frm.doc.portfolio_company,
				total_amount: frm.doc.total_amount,
				as_of: frm.doc.date,
			},
		})
		.then((r) => {
			let splits = r.message || [];
			if (!splits.length) {
				frappe.show_alert({
					message: "No active Carry Allocation % found for this stream - lines left unchanged.",
					indicator: "orange",
				});
				return;
			}

			let existing_wht = {};
			(frm.doc.lines || []).forEach((row) => {
				existing_wht[row.participant] = row.wht;
			});

			frm.clear_table("lines");
			splits.forEach((s) => {
				let row = frm.add_child("lines", {});
				row.participant = s.participant;
				row.amount = s.amount;
				row.wht = existing_wht[s.participant] || 0;
			});
			frm.refresh_field("lines");

			frappe.show_alert({
				message: `Lines auto-split across ${splits.length} participant(s) based on Carry Allocation %.`,
				indicator: "green",
			});
		});
}
