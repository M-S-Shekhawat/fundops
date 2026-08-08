# Shared helpers for Carry computations - used by the Carry Administration
# Script Report, and reusable from anywhere else (other reports, the
# Carry Distribution controller's pre-submit check, future API endpoints)
# without duplicating logic. Nothing in this file is UI code - it only
# reads doctypes and returns plain Python data structures.

import frappe
from frappe.utils import add_years, flt, getdate, today


def stream_key(row):
	"""
	Turns a row (dict-like, from Carry Allocation or Carry Pool Valuation)
	into a string key so the two doctypes can be matched up: a Carry
	Allocation row for stream_type=Portfolio Company + portfolio_company=X
	must line up with the Carry Pool Valuation row for that same fund +
	stream_type=Portfolio Company + portfolio_company=X.
	"""
	if row.get("stream_type") == "Portfolio Company":
		return "Portfolio Company:{0}".format(row.get("portfolio_company"))
	return "Fund"


def get_stream_totals(fund, as_of=None):
	"""
	{stream_key: {"total_ci": x, "realised": y}} - the LATEST Carry Pool
	Valuation row per stream (Fund itself, or each Portfolio Company),
	dated on or before as_of. Each row is a cumulative snapshot (not a
	delta), so only the newest one as of the chosen date matters - older
	rows for the same stream are superseded, not summed.
	"""
	as_of = as_of or today()
	rows = frappe.db.get_all(
		"Carry Pool Valuation",
		filters={"fund": fund, "date": ["<=", as_of]},
		fields=["stream_type", "portfolio_company", "date", "realised", "unrealised", "total_ci"],
		order_by="date asc",
	)
	totals = {}
	for row in rows:
		key = stream_key(row)
		# order_by date asc -> later rows overwrite earlier ones -> latest wins
		totals[key] = {
			"total_ci": flt(row.total_ci) or (flt(row.realised) + flt(row.unrealised)),
			"realised": flt(row.realised),
		}
	return totals


def get_active_allocations(fund, as_of=None):
	"""
	Carry Allocation rows for this fund that are 'open' as of the given
	date: effective_from on or before as_of, and effective_to either
	blank (still current) or on/after as_of.
	"""
	as_of = as_of or today()
	rows = frappe.db.get_all(
		"Carry Allocation",
		filters={"fund": fund, "effective_from": ["<=", as_of]},
		fields=["participant", "stream_type", "portfolio_company", "percent_entitled", "effective_from", "effective_to"],
	)
	return [row for row in rows if not row.effective_to or getdate(row.effective_to) >= getdate(as_of)]


def get_vested_percent(fund, as_of=None):
	"""
	% vested as of the given date, from this fund's Fund Vesting Schedule.
	Rule (client default): straight-line from vesting_start_date over
	vesting_duration_months, capped at 100.
	Custom schedule: the latest Vesting Milestone dated on or before as_of
	(milestones store a CUMULATIVE % as of that date, not incremental).
	Returns 0 if the fund has no vesting schedule set up yet.
	"""
	as_of = as_of or today()
	schedule = frappe.db.get_value(
		"Fund Vesting Schedule",
		{"fund": fund},
		["name", "vesting_basis", "vesting_start_date", "vesting_duration_months"],
		as_dict=True,
	)
	if not schedule:
		return 0

	if schedule.vesting_basis == "Custom schedule":
		milestones = frappe.db.get_all(
			"Vesting Milestone",
			filters={"parent": schedule.name, "milestone_date": ["<=", as_of]},
			fields=["milestone_date", "cumulative_percent_vested"],
			order_by="milestone_date desc",
			limit_page_length=1,
		)
		return flt(milestones[0].cumulative_percent_vested) if milestones else 0

	if not schedule.vesting_start_date or not schedule.vesting_duration_months:
		return 0

	start = getdate(schedule.vesting_start_date)
	as_of_date = getdate(as_of)
	if as_of_date <= start:
		return 0

	months_elapsed = (as_of_date.year - start.year) * 12 + (as_of_date.month - start.month)
	if as_of_date.day < start.day:
		months_elapsed -= 1
	months_elapsed = max(0, months_elapsed)

	pct = (months_elapsed / flt(schedule.vesting_duration_months)) * 100
	return min(100, pct)


def get_paid_totals_by_participant(fund, as_of=None):
	"""
	{participant: total net $ paid} across every POSTED Carry Distribution
	for this fund, dated on or before as_of. Plain SQL join because
	Carry Distribution Line is a child table (its own SQL table with a
	parent column) and frappe.db.get_all can't filter a child table by
	its parent's fields (status, fund, date) in one call.
	"""
	as_of = as_of or today()
	rows = frappe.db.sql(
		"""
		select line.participant as participant, sum(line.net_amount) as paid
		from `tabCarry Distribution Line` line
		inner join `tabCarry Distribution` dist on dist.name = line.parent
		where dist.fund = %(fund)s and dist.status = 'Posted' and dist.date <= %(as_of)s
		group by line.participant
		""",
		{"fund": fund, "as_of": as_of},
		as_dict=True,
	)
	return {row.participant: flt(row.paid) for row in rows}


def compute_carry_administration(fund, as_of=None):
	"""
	The core roll-up, equivalent to the old custom panel's math: for every
	participant with an active Carry Allocation on this fund as of as_of,
	work out Entitled ITD, Vested Entitled, Realised, At risk, Paid ITD,
	Remaining. Returns (rows, missing_streams, total_carried_interest).
	missing_streams lists any stream a participant is allocated on that
	has no Carry Pool Valuation yet (so it can't be included) - same
	warning-note case discussed earlier (e.g. the Deal Alpha situation).
	"""
	as_of = as_of or today()
	stream_totals = get_stream_totals(fund, as_of)
	alloc_rows = get_active_allocations(fund, as_of)
	vested_pct = get_vested_percent(fund, as_of)
	paid_totals = get_paid_totals_by_participant(fund, as_of)

	participants = sorted({row.participant for row in alloc_rows})
	investor_types = {}
	investor_statuses = {}
	if participants:
		investor_rows = frappe.db.get_all(
			"Investor", filters={"name": ["in", participants]}, fields=["name", "investor_type", "status"]
		)
		investor_types = {d.name: d.investor_type for d in investor_rows}
		investor_statuses = {d.name: d.status for d in investor_rows}

	missing_streams = set()
	rows = []
	for participant in participants:
		entitled_itd = 0.0
		realised = 0.0
		for row in alloc_rows:
			if row.participant != participant:
				continue
			key = stream_key(row)
			totals = stream_totals.get(key)
			if not totals:
				missing_streams.add(
					"Portfolio Company - {0}".format(row.portfolio_company)
					if row.stream_type == "Portfolio Company"
					else "Fund carry"
				)
				continue
			entitled_itd += (flt(row.percent_entitled) / 100) * totals["total_ci"]
			realised += (flt(row.percent_entitled) / 100) * totals["realised"]

		vested_entitled = entitled_itd * (vested_pct / 100)
		at_risk = vested_entitled - realised
		paid_itd = flt(paid_totals.get(participant))
		remaining = entitled_itd - paid_itd

		rows.append(
			{
				"participant": participant,
				"investor_type": investor_types.get(participant),
				"status": investor_statuses.get(participant),
				"percent_vested": vested_pct,
				"entitled_itd": entitled_itd,
				"vested_entitled": vested_entitled,
				"realised": realised,
				"at_risk": at_risk,
				"paid_itd": paid_itd,
				"remaining": remaining,
			}
		)

	total_carried_interest = sum(t["total_ci"] for t in stream_totals.values())
	return rows, missing_streams, total_carried_interest


def get_active_participants_for_stream(fund, stream_type, portfolio_company, as_of=None):
	"""
	Set of participants with a currently-open Carry Allocation on this
	exact stream, as of as_of. Used by Carry Distribution's before_submit
	check - a distribution line can't pay someone who isn't allocated.
	"""
	as_of = as_of or today()
	rows = frappe.db.get_all(
		"Carry Allocation",
		filters={
			"fund": fund,
			"stream_type": stream_type,
			"portfolio_company": portfolio_company if stream_type == "Portfolio Company" else "",
		},
		fields=["participant", "effective_from", "effective_to"],
	)
	return {
		row.participant
		for row in rows
		if getdate(row.effective_from) <= getdate(as_of) and (not row.effective_to or getdate(row.effective_to) >= getdate(as_of))
	}


@frappe.whitelist()
def get_carry_administration(fund, as_of_date=None):
	"""
	Whitelisted wrapper around compute_carry_administration, called by the
	Fund form's inline "Carry Administration" panel (fund.js). Returns the
	same numbers as the standalone Carry Administration Script Report -
	one function does the math, both the report and this panel just
	display it differently.
	"""
	rows, missing_streams, total_carried_interest = compute_carry_administration(fund, as_of_date)
	return {
		"rows": rows,
		"missing_streams": sorted(missing_streams),
		"total_carried_interest": total_carried_interest,
	}


@frappe.whitelist()
def get_distribution_line_counts(names):
	"""
	{distribution_name: line_count} for the given list of Carry
	Distribution names - used by the Fund page's Carry Distributions
	panel to show a "Lines" column. A plain SQL group-by because Carry
	Distribution Line is a child table and can't be queried with
	frappe.client.get_list the way a normal doctype can.
	"""
	if isinstance(names, str):
		names = frappe.parse_json(names)
	if not names:
		return {}
	rows = frappe.db.sql(
		"""
		select parent, count(*) as count
		from `tabCarry Distribution Line`
		where parent in %(names)s
		group by parent
		""",
		{"names": names},
		as_dict=True,
	)
	return {row.parent: row.count for row in rows}


@frappe.whitelist()
def get_vesting_preview(fund):
	"""
	A friendly preview table (date -> cumulative % vested) for this
	fund's vesting schedule, shown on the Fund page's Fund Vesting
	Schedule panel:
	- Custom schedule: just the Milestone rows as entered.
	- Rule (client default): computed year-by-year from the start date
	  out to the full duration, so a straight-line rule shows the same
	  kind of readable table a custom schedule does, instead of just the
	  three raw input numbers.
	"""
	schedule = frappe.db.get_value(
		"Fund Vesting Schedule",
		{"fund": fund},
		["name", "vesting_basis", "vesting_start_date", "vesting_duration_months"],
		as_dict=True,
	)
	if not schedule:
		return []

	if schedule.vesting_basis == "Custom schedule":
		return frappe.db.get_all(
			"Vesting Milestone",
			filters={"parent": schedule.name},
			fields=["milestone_date as date", "cumulative_percent_vested as cumulative_percent"],
			order_by="milestone_date asc",
		)

	if not schedule.vesting_start_date or not schedule.vesting_duration_months:
		return []

	start = getdate(schedule.vesting_start_date)
	duration_years = max(1, round(schedule.vesting_duration_months / 12))
	preview = []
	for year in range(0, duration_years + 1):
		d = add_years(start, year)
		pct = min(100, (year * 12 / schedule.vesting_duration_months) * 100)
		preview.append({"date": str(d), "cumulative_percent": pct})
	return preview


@frappe.whitelist()
def get_allocation_split(fund, stream_type, total_amount, portfolio_company=None, as_of=None):
	"""
	Splits total_amount across every participant with a currently-active
	Carry Allocation % on this exact stream, proportional to their raw %
	(NOT rescaled to sum to 100 - if allocations only add up to say 70%,
	30% of total_amount is deliberately left unallocated, same as before).

	Uses largest-remainder rounding, working in integer cents/paise, so
	the split always sums EXACTLY to what it should (the target being the
	sum of participants' raw shares, not total_amount itself) - shares
	must come from each participant's own % of total_amount, with only
	leftover fractional cents distributed by largest remainder, never by
	rescaling percentages against each other.

	portfolio_company defaults to None (not a required positional arg)
	because frappe.call() from JS omits undefined keys entirely - when
	Stream Type is Fund and portfolio_company is left blank client-side,
	that key never reaches the server at all.
	"""
	total_amount = flt(total_amount)
	as_of = as_of or today()

	rows = get_active_allocations(fund, as_of)
	rows = [
		r
		for r in rows
		if r.stream_type == stream_type
		and (stream_type != "Portfolio Company" or r.portfolio_company == portfolio_company)
	]
	if not rows or total_amount <= 0:
		return []

	shares = []
	cents_total = 0
	for r in rows:
		exact_cents = (flt(r.percent_entitled) / 100) * total_amount * 100
		floor_cents = int(exact_cents)
		remainder = exact_cents - floor_cents
		shares.append(
			{
				"participant": r.participant,
				"percent_entitled": flt(r.percent_entitled),
				"cents": floor_cents,
				"remainder": remainder,
			}
		)
		cents_total += floor_cents

	target_cents = round(sum(flt(r.percent_entitled) for r in rows) / 100 * total_amount * 100)
	leftover = target_cents - cents_total

	shares.sort(key=lambda s: s["remainder"], reverse=True)
	i = 0
	while leftover > 0 and shares:
		shares[i % len(shares)]["cents"] += 1
		leftover -= 1
		i += 1

	return [
		{"participant": s["participant"], "percent_entitled": s["percent_entitled"], "amount": s["cents"] / 100}
		for s in shares
	]
