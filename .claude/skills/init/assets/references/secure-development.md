# Secure development

Load this when writing or reviewing code that touches untrusted input, auth,
subprocesses, files, the network, secrets or dependencies, and when a maintainer
answers the OpenSSF Best Practices security criteria. Walk the principles for a
design, the checklist for a diff, the tooling once per repo.

## Contents

- [Design principles](#design-principles)
- [Common error classes](#common-error-classes)
- [Tooling](#tooling)
- [OpenSSF Best Practices](#openssf-best-practices)

---

## Design principles

Saltzer and Schroeder's principles; in review, ask the question beside each.

| Principle | In code review, ask |
|---|---|
| Economy of mechanism | Is this the smallest design that works? Could a reader audit it in one sitting? |
| Fail-safe defaults | Is access denied unless granted? Does an error path deny rather than allow? |
| Complete mediation | Is every access to every object checked, on every path, not just the first? |
| Open design | Does safety rest on a key or credential, not on the code or format being secret? |
| Least privilege | Does each process, token and file mode carry only what the task needs? |
| Separation of privilege | Does a sensitive action need more than one condition or party? |
| Least common mechanism | Is state or a credential shared between callers or tenants that need not share it? |
| Psychological acceptability | Is the secure way also the easy way, so nobody works around it? |

## Common error classes

Each row is a check to run on the diff (OWASP Top 10, CWE Top 25).

| Class | Check |
|---|---|
| Injection: SQL, shell, template, LDAP | No string-built queries or commands; parameterised queries; subprocess with an argument list, never `shell=True` or `os.system` on input |
| Path traversal | Resolve the path, then confirm it stays under the allowed root; reject `..`, absolute paths and symlink escapes |
| XXE and unsafe deserialisation | No `pickle`, `yaml.load`, `eval` or native object deserialisation on untrusted data; XML parsers with external entities off |
| SSRF | Fetches of user-supplied URLs use an allowlist of schemes and hosts and block private and link-local addresses, after redirects |
| Broken access control | Every endpoint and object lookup checks the caller's right to that object, server-side; no trust in client-supplied ids or roles |
| Secrets in code or logs | No keys, tokens or passwords in source, fixtures, history, error text or logs; read from the environment or a vault; run a secret scan |
| Insecure randomness | Tokens, ids and nonces from a CSPRNG (`secrets`, `crypto.randomBytes`), not `random` or `Math.random` |
| Missing input validation | Untrusted input checked for type, length, range and format at the boundary; reject rather than repair |
| Unsafe temp files | Create with `mkstemp` or `tempfile`, never a predictable name in a shared directory; restrictive mode |
| TLS verification off | No `verify=False`, `rejectUnauthorized: false` or trust-all contexts; hostname checks on |
| Weak crypto | No MD5 or SHA-1 for security, no home-made schemes; passwords hashed with a slow salted hash |
| Dependency vulnerabilities | Lockfile committed; new and changed dependencies audited; advisories fixed or recorded |

## Tooling

Set these up once; CI then enforces them.

- **Security linters.** Python: enable ruff's `S` (bandit) rules. JavaScript and
  TypeScript: `eslint-plugin-security` or the language's equivalent. Treat a new
  finding as a failure; a suppression carries a reason.
- **Fuzzing.** Property-based tests (`hypothesis`, `fast-check`) on every parser,
  decoder and validator of untrusted input: assert it never crashes, hangs or
  accepts what the spec forbids. Run them in CI with a fixed seed budget.
- **Secret scanning.** Enable the host's push protection and run a scanner
  (`gitleaks`, `trufflehog`) in CI and as a pre-commit hook.
- **Dependency alerts.** Turn on Dependabot or equivalent security updates, and
  run an audit (`pip-audit`, `npm audit`) in CI.
- **OpenSSF Scorecard.** Run it as a workflow; read the failing checks as a
  to-do list (pinned actions, token permissions, branch protection, SAST).

## OpenSSF Best Practices

A maintainer answers these in the passing-level questionnaire; the evidence is
what this page asks for.

| Criterion | Evidence |
|---|---|
| `know_secure_design` | A primary developer knows the design principles above and how they apply to this project; this reference is the written record |
| `know_common_errors` | A primary developer knows the common error classes and how to avoid them; the checklist is walked for code touching untrusted input |
| Static analysis | Security linters run in CI and findings are fixed |
| Dynamic analysis | Fuzzing or property tests cover untrusted-input parsers |
| Vulnerability reporting | A `SECURITY` policy names a private channel and a response time |
| No leaked credentials | Secret scanning is on; none in the repository |
| Dependencies | Known-vulnerable dependencies are tracked and fixed |
