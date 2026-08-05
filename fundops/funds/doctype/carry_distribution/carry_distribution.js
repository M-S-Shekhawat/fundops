// Copyright (c) 2026, your organization
// Client script for Carry Distribution.
//
// A Carry Distribution is a real, standalone document (not a hidden child
// table) so it gets its own form with a native, reliable grid for "Lines"
// (participant + amount rows) instead of another hand-rolled dialog. The
// "Carry distributions" panel on Fund Summary lists these documents live
// and links here via the "View" button / "New distribution" button.

frappe.ui.form.on("Carry Distribution", {
	refresh(frm) {
		if (!frm.is_new() && frm.doc.status === "Draft") {
			frm.add_custom_button("Post Distribution", () => {
				frappe.confirm(
					"Post this distribution? Once posted, each line's Net amount counts toward that " +
						"participant's Paid ITD on the linked Fund's Carry administration panel (computed live " +
						"from every posted distribution - nothing is written back onto the fund itself), and " +
						"this can't be undone from here.",
					() => {
						frm.call("post_distribution").then(() => {
							frappe.show_alert({ message: "Posted", indicator: "green" });
							frm.reload_doc();
						});
					}
				);
			}).addClass("btn-primary");
		}

		if (frm.doc.status === "Posted") {
			frm.set_df_property("lines", "read_only", 1);
			frm.dashboard.set_headline_alert(
				'<div class="row"><div class="col-xs-12"><span class="indicator green">Posted - counted in Carry administration\'s Paid ITD</span></div></div>'
			);
		}
	},
});
