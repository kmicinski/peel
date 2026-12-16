#lang racket

;; Factorial, two ways. Put the cursor before (* n ...) and press C-k:
;; paredit kills to the end of the list and the brackets stay balanced.

(provide fact fact-iter)

(define (fact n)
  (if (zero? n)
      1
      (* n (fact (sub1 n)))))

(define (fact-iter n [acc 1])
  (cond
    [(zero? n) acc]
    [else (fact-iter (sub1 n) (* n acc))]))

(module+ test
  (require rackunit)
  (check-equal? (fact 5) 120)
  (check-equal? (fact-iter 5) 120)
  (check-equal? (map fact '(0 1 2 3)) '(1 1 2 6)))

(module+ main
  (for ([n (in-range 6)])
    (printf "~a! = ~a\n" n (fact n))))
