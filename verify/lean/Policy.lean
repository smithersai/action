def accept (sameId sameSha wait : Bool) (status : String) : Bool :=
  sameId && sameSha && (status == "success" ||
    (!wait && ["queued", "pending", "running", "waiting", "blocked"].contains status))

theorem identity (i s w : Bool) (r : String) (h : accept i s w r = true) :
    i = true ∧ s = true := by
  cases i <;> cases s <;> simp_all [accept]

theorem requiredCheck (i s : Bool) (r : String) :
    accept i s true r = true ↔ i = true ∧ s = true ∧ r = "success" := by
  simp [accept, and_assoc]

theorem pendingOnly : accept true true false "pending" = true ∧
    accept true true true "pending" = false := by decide

#print axioms identity
#print axioms requiredCheck
#print axioms pendingOnly
