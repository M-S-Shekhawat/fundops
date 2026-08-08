# Carry Administration - Script Report
#
# Replaces the old custom HTML "Carry administration" panel. Nothing here
# is stored data - it's computed fresh on every run of the report from
# Carry Allocation, Carry Pool Valuation, Fund Vesting Schedule, and
# posted Carry Distribution records, via the shared helpers in
# funds_ops.funds.carry_utils (kept separate so other code can reuse the
# same math later without going through the report layer).
#
# Filters (Fund, As Of Date) are defined on the Report record itself
# (Desk -> Report -> Carry Administration -> Filters table), not here.

import frappe
from frappe.utils import flt, today

from funds_ops.funds.carry_utils import compute_carry_administration


def execute(filters=None):
	filters = frappe._dict(filters or {})
	columns = get_columns()

	fund = filters.get("fund")
	if not fund:
		return columns, [], "Pick a Fund above to see its Carry Administration roll-up.", None, None

	as_of = filters.get("as_of_date") or today()
	rows, missing_streams, total_carried_interest = compute_carry_administration(fund, as_of)

	message = None
	if missing_streams:
		message = (
			"No Carry Pool Valuation found (as of {0}) for: {1} - those streams' entitled/realised "
			"figures are excluded from participants below until a valuation is added.".format(
				as_of, ", ".join(sorted(missing_streams))
			)
		)

	total_entitled = sum(flt(r["entitled_itd"]) for r in rows)
	total_vested = sum(flt(r["vested_entitled"]) for r in rows)
	total_realised = sum(flt(r["realised"]) for r in rows)
	total_paid = sum(flt(r["paid_itd"]) for r in rows)

	report_summary = [
		{"value": total_carried_interest, "label": "Total Carried Interest", "datatype": "Currency"},
		{"value": total_entitled, "label": "Allocated (Entitled ITD)", "datatype": "Currency"},
		{"value": total_vested, "label": "Allocated (Vested)", "datatype": "Currency"},
		{"value": total_realised, "label": "Realised", "datatype": "Currency"},
		{"value": total_carried_interest - total_entitled, "label": "Unallocated / Pools", "datatype": "Currency"},
		{"value": total_paid, "label": "Distributed ITD", "datatype": "Currency"},
	]

	return columns, rows, message, None, report_summary


def get_columns():
	return [
		{"label": "Participant", "fieldname": "participant", "fieldtype": "Link", "options": "Investor", "width": 180},
		{"label": "Type", "fieldname": "investor_type", "fieldtype": "Data", "width": 80},
		{"label": "% Vested", "fieldname": "percent_vested", "fieldtype": "Percent", "width": 90},
		{"label": "Entitled ITD", "fieldname": "entitled_itd", "fieldtype": "Currency", "width": 130},
		{"label": "Vested Entitled", "fieldname": "vested_entitled", "fieldtype": "Currency", "width": 130},
		{"label": "Realised", "fieldname": "realised", "fieldtype": "Currency", "width": 120},
		{"label": "At Risk", "fieldname": "at_risk", "fieldtype": "Currency", "width": 110},
		{"label": "Paid ITD", "fieldname": "paid_itd", "fieldtype": "Currency", "width": 120},
		{"label": "Remaining", "fieldname": "remaining", "fieldtype": "Currency", "width": 120},
	]
