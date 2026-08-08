# Copyright (c) 2026, Manohar Singh and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.utils import flt


class CarryPoolValuation(Document):
	def validate(self):
		# Total CI is always Realised + Unrealised - never typed in
		# directly, so it can't drift out of sync with the two inputs
		# it's derived from.
		self.total_ci = flt(self.realised) + flt(self.unrealised)
