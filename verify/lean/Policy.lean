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

/-- One decoded poll after dispatch. A requested sleep is interrupted. Only
a matching run ID establishes completion, even if its revision or time fails. -/
def finished (r : String) : Bool :=
  ["success", "failure", "cancelled", "error"].contains r

def cancelAfterPoll (i s w timely : Bool) (r : String) : Bool :=
  !(i && finished r) && !(timely && accept i s w r)

/-- Interrupting a required check leaves exactly the matching terminal runs alone.
This holds for every status string and every revision and deadline outcome. -/
theorem requiredCleanup (i s timely : Bool) (r : String) :
    cancelAfterPoll i s true timely r = !(i && finished r) := by
  cases h : accept i s true r with
  | false => simp [cancelAfterPoll, h]
  | true =>
    obtain ⟨hi, _, hr⟩ := (requiredCheck i s r).mp h
    subst i; subst r
    cases s <;> cases timely <;> decide

/-- Dispatch-only mode can spare an additional run exactly when the observed
unfinished run is timely and matches both the dispatch and expected revision. -/
theorem cleanupDifference (i s timely : Bool) (r : String) :
    (cancelAfterPoll i s true timely r = true ∧ cancelAfterPoll i s false timely r = false) ↔
      i = true ∧ s = true ∧ timely = true ∧
        r ∈ ["queued", "pending", "running", "waiting", "blocked"] := by
  constructor
  · rintro ⟨required, early⟩
    rw [requiredCleanup] at required
    have accepted : timely = true ∧ accept i s false r = true := by
      simpa [cancelAfterPoll, required] using early
    obtain ⟨hi, hs, ok | ⟨_, active⟩⟩ := (acceptanceIff i s false r).mp accepted.2
    · subst i; subst r; simp [finished] at required
    · exact ⟨hi, hs, accepted.1, active⟩
  · rintro ⟨rfl, rfl, rfl, active⟩
    simp at active
    rcases active with h | h | h | h | h <;> subst r <;> decide

#print axioms requiredCleanup
#print axioms cleanupDifference

namespace PollDeadline

inductive Outcome where
  | cancel
  | lateSuccess
  | success

structure Progress where
  decode : Nat     -- Time to fetch and decode an unfinished status.
  oversleep : Nat  -- Extra time before the requested sleep actually returns.

/-- Required check with matching IDs and revisions. Start the clock at dispatch.
The last response reports success. Assume integer times, immediate reporting
and no transport errors or interruptions. -/
def monitor (deadline interval finalCost elapsed : Nat) (progress : List Progress) : Outcome :=
  if elapsed ≥ deadline then .cancel
  else match progress with
    | [] => if elapsed + finalCost < deadline then .success else .lateSuccess
    | step :: rest =>
      let decoded := elapsed + step.decode
      if decoded ≥ deadline then .cancel
      else
        let delay := min interval (deadline - decoded)
        monitor deadline interval finalCost (decoded + delay + step.oversleep) rest

/-- The uncapped schedule determines both cutoffs for any number of polls.
Missing the last request cancels the run. A late decoded success fails without
cancelling the completed run. Initially elapsed is the dispatch cost. -/
theorem schedule (deadline interval finalCost elapsed : Nat) (progress : List Progress) :
    monitor deadline interval finalCost elapsed progress =
      let costs := progress.map fun step => step.decode + step.oversleep
      let start := elapsed + costs.sum + progress.length * interval
      if start ≥ deadline then .cancel
      else if start + finalCost < deadline then .success else .lateSuccess := by
  induction progress generalizing elapsed with
  | nil => simp [monitor]
  | cons step rest ih =>
    rw [monitor]
    simp only [List.map_cons, List.sum_cons, List.length_cons, Nat.succ_mul]
    split
    · rw [ite_eq_left (by omega)]
    · split
      · rw [ite_eq_left (by omega)]
      · simp only [ih]
        repeat' split
        all_goals first | rfl | omega

#print axioms schedule

end PollDeadline
