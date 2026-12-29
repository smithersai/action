import Policy

def main : IO Unit := do
  let stdin ← IO.getStdin
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    match line.trimAscii.toString.splitOn " " with
    | [i,s,w,r] => IO.println (accept (i == "1") (s == "1") (w == "1") r)
    | [i,s,w,t,r] =>
      let timely := t == "1"
      let ok := timely && accept (i == "1") (s == "1") (w == "1") r
      let cancel := cancelAfterPoll (i == "1") (s == "1") (w == "1") timely r
      -- By modeDifference, only unfinished matching runs distinguish the two modes.
      let poll := w == "1" && timely && accept (i == "1") (s == "1") false r && !ok
      IO.println s!"{ok} {cancel} {poll}"
    | _ => throw (IO.userError "invalid vector")
