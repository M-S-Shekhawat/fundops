# Copyright (c) 2026, your organization and contributors
# For license information, please see license.txt

import json

import frappe
from frappe.model.document import Document
from frappe.utils import flt


class CarryDistribution(Document):
	def validate(self):
		# total_amount is an INPUT (the full amount authorized for this
		# distribution event, set at creation time) - NOT recalculated
		# from Lines, because Lines can legitimately add up to less than
		# total_amount (whatever % of the stream isn't allocated to any
		# participant). allocated_amount/unallocated_amount are the ones
		# derived from Lines, every time.
		for line in self.lines:
			line.net_amount = flt(line.amount) - flt(line.wht)

		self.allocated_amount = sum(flt(line.amount) for line in self.lines)
		self.unallocated_amount = flt(self.total_amount) - self.allocated_amount
		self.total_net = sum(flt(line.net_amount) for line in self.lines)
		self.total_lines = len(self.lines)

	@frappe.whitelist()
	def post_distribution(self):
		"""
		Marks this distribution Posted. That status flip is the ONLY
		effect posting has - it does NOT write anything back into Fund
		Summary any more. Carry administration's "Paid ITD" is computed
		live (see get_paid_totals_by_participant below) by summing every
		POSTED distribution's lines straight from the database, so there's
		nothing to keep in sync here, and no risk of this save colliding
		with someone editing the Fund Summary in another tab (the
		"Document has been modified after you have opened it" case that
		used to come from this exact write-back).

		Still validates that every line's participant actually has a
		current Carry allocation % on this distribution's stream - that's
		the modern equivalent of the old "add them to Carry administration
		first" check, just pointed at the panel that's now the real source
		of who's a participant.
		"""
		if self.status == "Posted":
			frappe.throw("This distribution has already been posted.")
		if not self.lines:
			frappe.throw("Add at least one line before posting.")

		fund = frappe.get_doc("Fund Summary", self.fund)
		allocated = {
			row.participant
			for row in fund.carry_allocations
			if not row.effective_to
			and row.stream_type == self.stream_type
			and (self.stream_type != "Deal" or row.deal == self.deal)
		}
		missing = sorted({line.participant for line in self.lines if line.participant not in allocated})
		if missing:
			frappe.throw(
				"These participants don't have a current Carry allocation % on this stream yet - "
				"add one in Carry allocation first, then post this distribution again: {0}".format(
					", ".join(missing)
				)
			)

		self.status = "Posted"
		self.save()

		return {"status": "Posted"}


@frappe.whitelist()
def get_paid_totals_by_participant(fund, as_of=None):
	"""
	{participant: total net $ paid} across every POSTED Carry Distribution
	for this fund, optionally restricted to distributions dated on or
	before `as_of` - Carry administration's "As of" is a snapshot date, so
	a distribution dated AFTER it must not count yet. This is what Carry
	administration's "Paid ITD" column is computed from on every render -
	it is never stored on Fund Summary. A plain SQL join because Carry
	Distribution Line is a child table (its own SQL table, with
	parent/parenttype columns) and frappe.client.get_list can't filter a
	child table by its PARENT's fields (status, fund, date) in one call.
	"""
	conditions = "dist.fund = %(fund)s and dist.status = 'Posted'"
	params = {"fund": fund}
	if as_of:
		conditions += " and dist.date <= %(as_of)s"
		params["as_of"] = as_of

	rows = frappe.db.sql(
		f"""
		select line.participant as participant, sum(line.net_amount) as paid
		from `tabCarry Distribution Line` line
		inner join `tabCarry Distribution` dist on dist.name = line.parent
		where {conditions}
		group by line.participant
		""",
		params,
		as_dict=True,
	)
	return {row.participant: flt(row.paid) for row in rows}


@frappe.whitelist()
def create_and_post_distribution(fund, date, stream_type, total_amount, lines, deal=None, remarks=None):
	"""
	Single atomic call used by the "New distribution" dialog on Fund
	Summary's Carry tab: creates the Carry Distribution (with its Lines)
	and posts it in the same request.

	This exists instead of the two separate client-side calls
	(frappe.client.insert, then a doc-method call) that used to build
	this - passing a full document object back and forth between two
	round-trips is fragile (easy to end up sending an empty/undefined
	body, which surfaces as a confusing json.decoder.JSONDecodeError).
	One plain whitelisted function with simple arguments is far more
	robust, and it makes the create+post a single transaction: if
	posting fails validation, the whole thing rolls back rather than
	leaving an unposted Draft behind.

	total_amount is passed through explicitly and stored as-is (see
	CarryDistribution.validate) - it's the "Total amount" the dialog's
	user typed in, which is deliberately not always the same as the sum
	of `lines` (whatever % of the stream isn't allocated to anyone stays
	unallocated, it isn't silently added to the lines).

	`lines` arrives from frappe.call() as a JSON string in most Frappe
	versions but occasionally already-parsed - handle both.
	"""
	if isinstance(lines, str):
		lines = json.loads(lines)
	if not lines:
		frappe.throw("Add at least one line before posting.")

	doc = frappe.new_doc("Carry Distribution")
	doc.fund = fund
	doc.date = date
	doc.stream_type = stream_type
	doc.deal = deal or None
	doc.total_amount = flt(total_amount)
	doc.remarks = remarks or ""
	for line in lines:
		doc.append(
			"lines",
			{
				"participant": line.get("participant"),
				"amount": flt(line.get("amount")),
				"wht": flt(line.get("wht")),
			},
		)
	doc.insert()
	doc.post_distribution()

	return {"name": doc.name}
