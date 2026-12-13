# PR review guide

This is guidance for reviewing a pull request in any language. It is not
an exhaustive checklist, not a linter vocabulary, and not something a
finding must quote. Report a concrete defect when you can point at a
line in the diff and explain what is wrong and why it matters. Do not
copy a linter's rules into your comments.

## General review

Look for concrete defects in the changed code, including:

- **Correctness:** wrong condition, off-by-one, a retry that cannot
  succeed, a path that ignores a failed result the caller needed,
  broken invariants of the surrounding code.
- **Concurrency:** races; work that outlives its request, job, or
  cancellation (a background task with no stop path; ignoring a
  cancelled context); missing synchronization; shared mutable state
  without a lock or equivalent.
- **Error handling:** swallowed or discarded errors that matter;
  fail-open on auth or verification; retries that hide the last error.
- **API and schema compatibility:** changed signatures, implicit
  contract breaks, migrations or schema changes that leave existing
  data or policies wrong.
- **Tests:** tests that do not exercise the new behaviour; tests that
  would stay green if the defect were present; missing guards that
  keep integration tests from hitting a real system.
- **Security:** authz holes, secrets in logs or responses, overly
  broad grants or policies that look enforced but read as open,
  untrusted input treated as trusted.
- **Operability:** a script or job that can be pointed at the wrong
  host, a lease or timeout that will not hold for the work, silent
  failure in a background loop.

## Emergent issues in AI-assisted engineering

These show up often in model-written or model-edited diffs and are in
scope even when no repo rule names them, in any language:

- **Plausible but wrong:** code that reads as a careful design and
  does the opposite (a retry that reuses a spent body; a "health
  check" that fails open).
- **Swallowed errors** assigned to `_`, an empty `catch`, an ignored
  rejection, or a check that does not actually handle failure.
- **Retry and timeout mistakes:** no rewind of a consumed request
  body; retrying non-transient errors; sleeping past cancellation;
  giving up with a success or empty result.
- **Leaked background work:** a task, timer, or goroutine with no
  stop path, or one that switches to a detached background context so
  it outlives the job or request.
- **Fail-open auth:** "if the secret is set, verify" — a missing
  secret accepts the request.
- **Authz that looks safe:** a policy or middleware that appears to
  be on but reads as open (a hook registered but not applied to the
  route; a row-level policy enabled with an always-true check on
  per-owner data).
- **CI-green so it's fine:** a defect that existing tests cannot see
  (first-try-success tests, a delay longer than the test).
- **Hallucinated APIs** or flags that do not exist.
- **Copy-paste** that brings the wrong name, path, or condition with
  it.
- **Overbroad refactors** that change behaviour beyond the commit
  message, or that "clean up" a safety check.

Examples may mention a particular stack; they are illustrations, not
the scope of the review.
