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

theorem listedNonSuccessStatus (w : Bool) (r : String)
    (h : r ∈ ["queued", "pending", "running", "waiting", "blocked"]) :
    accept true true w r = !w := by
  simp at h
  rcases h with h | h | h | h | h <;> subst r <;> cases w <;> decide

theorem acceptanceIff (i s w : Bool) (r : String) :
    accept i s w r = true ↔
      i = true ∧ s = true ∧ (r = "success" ∨
        (w = false ∧ r ∈ ["queued", "pending", "running", "waiting", "blocked"])) := by
  simp [accept, and_assoc]

#print axioms acceptanceIff
#print axioms listedNonSuccessStatus
#print axioms identity
#print axioms requiredCheck
#print axioms pendingOnly
