# Expense split totals and deployment follow-up

User reported that exact-value and percentage splits on the live edit-expense form did not make sense: the full bill must always be allocated. Work from main (`00f0f99`) independently of live presence PR #3.

- Make the exact/percentage edit controls self-balancing via a visible, selectable remaining-share participant. The fixed entries plus the derived remainder must equal the bill in cents or 100.00% in basis points. Prohibit invalid, negative or overallocated shares; never save incomplete or inconsistent totals.
- Seed each method with a complete allocation on switch; keep equal intent for percentage mode, and carry valid prior amounts into the other mode when converting. Changing the bill or participants updates the remainder. Do not silently change a historical inconsistent expense; surface discrepancy and require a reviewed save.
- Verify frontend and backend cent/basis-point arithmetic, API invariants and membership consistency, create/edit/rounding/legacy cases, and a mobile edit/save against the local database.
- Check the publicly served frontend bundle and last publish workflow (no private live bill data accessed). If production is behind, document the verified registry/deployment blocker separately from source fixes. Do not access or modify real deployment without credentials and authorization.
