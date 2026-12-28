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

/-- Requiring completion cannot make a previously rejected observation acceptable. -/
theorem waitingRefinesDispatch (i s : Bool) (r : String)
    (h : accept i s true r = true) : accept i s false r = true := by
  obtain ⟨hi, hs, hr⟩ := (requiredCheck i s r).mp h
  subst i; subst s; subst r
  decide

/-- Exactly the matching, unfinished statuses distinguish the two modes. -/
theorem modeDifference (i s : Bool) (r : String) :
    (accept i s false r = true ∧ accept i s true r = false) ↔
      i = true ∧ s = true ∧ r ∈ ["queued", "pending", "running", "waiting", "blocked"] := by
  constructor
  · rintro ⟨early, late⟩
    obtain ⟨hi, hs, ok | ⟨_, active⟩⟩ := (acceptanceIff i s false r).mp early
    · have h := (requiredCheck i s r).mpr ⟨hi, hs, ok⟩
      simp [h] at late
    · exact ⟨hi, hs, active⟩
  · rintro ⟨rfl, rfl, active⟩
    exact ⟨listedNonSuccessStatus false r active, listedNonSuccessStatus true r active⟩

#print axioms waitingRefinesDispatch
#print axioms modeDifference

/-- Without required completion, a matching observation is accepted exactly when it
succeeded or is in one of the listed unfinished statuses. -/
theorem dispatchCheck (i s : Bool) (r : String) :
    accept i s false r = true ↔
      i = true ∧ s = true ∧ (r = "success" ∨ r = "queued" ∨ r = "pending" ∨
        r = "running" ∨ r = "waiting" ∨ r = "blocked") := by
  simpa using acceptanceIff i s false r

example : accept true true false "blocked" = true :=
  (dispatchCheck true true "blocked").mpr (by simp)

#print axioms dispatchCheck
