; Each code unit contributes a line-safe fragment to escapeCommand.
(declare-const c Int)
(assert (and (<= 0 c) (<= c 65535)))
(define-fun fragment () String
 (ite (= c 37) "%25" (ite (= c 13) "%0D" (ite (= c 10) "%0A" (str.from_code c)))))
(check-sat)
(assert (or (str.contains fragment (str.from_code 10)) (str.contains fragment (str.from_code 13))))
(check-sat)
