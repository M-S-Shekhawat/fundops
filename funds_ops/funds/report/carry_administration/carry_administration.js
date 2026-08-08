// Copyright (c) 2026, Manohar Singh and contributors
// For license information, please see license.txt

// Defines the actual filter INPUTS shown at the top of this Script Report
// page (Fund, As Of Date). The Report record's own "Filters" table
// (filled in via Desk) only documents/validates filter metadata - it does
// NOT render the on-screen boxes for a Script Report. This file is what
// renders them, and is also what frappe.set_route's route_options (used
// by the "Carry Administration" button on the Fund form) actually fill in.

frappe.query_reports["Carry Administration"] = {
	filters: [
		{
			fieldname: "fund",
			label: "Fund",
			fieldtype: "Link",
			options: "Fund",
			reqd: 1,
		},
		{
			fieldname: "as_of_date",
			label: "As Of Date",
			fieldtype: "Date",
			default: frappe.datetime.get_today(),
		},
	],
};
