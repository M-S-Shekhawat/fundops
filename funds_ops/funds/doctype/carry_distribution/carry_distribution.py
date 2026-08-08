# Copyright (c) 2026, Manohar Singh and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.utils import flt, getdate

from funds_ops.funds.carry_utils import get_active_participants_for_stream


class CarryDistribution(Document):
	def validate(self):
		# Net Amount per line, and the Allocated/Unallocated split on the
		# parent, are always derived here - never typed in directly.
		# Total Amount stays a real input (the full amount authorized for
		# this distribution event) - Lines can legitimately add up to
		# less than Total Amount, whatever % isn't allocated to anyone.
		for line in self.lines:
			line.net_amount = flt(line.amount) - flt(line.wht)

		self.allocated_amount = sum(flt(line.amount) for line in self.lines)
		self.unallocated_amount = flt(self.total_amount) - self.allocated_amount

	def before_submit(self):
		"""
		Runs when the workflow's "Approve" action moves this document
		from Pending Approval to Posted (docstatus 0 -> 1, handled by
		Frappe's own submit machinery via the Workflow's Doc Status
		mapping). Blocks posting if any line's participant doesn't
		currently have an active Carry Allocation % on this exact
		stream - the modern equivalent of the old design's same check,
		just run at approval time instead of at an explicit "post" call.
		"""
		if not self.lines:
			frappe.throw("Add at least one line before this can be posted.")

		active_participants = get_active_participants_for_stream(
			self.fund, self.stream_type, self.portfolio_company, as_of=self.date
		)
		missing = sorted({line.participant for line in self.lines if line.participant not in active_participants})
		if missing:
			frappe.throw(
				"These participants don't have a current Carry Allocation % on this stream - "
				"add one in Carry Allocation first, then approve again: {0}".format(", ".join(missing))
			)
