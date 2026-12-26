# Third-party attribution

The purge extension's refusal-pattern corpus, refusal-retry wording, tail boost
wording, operator-intent-first unrestricted persona approach, audit conventions, and
rule and skill import validation approaches are adapted from
[`dsh-purge-community`](https://github.com/kingcharleslzy-ai/dsh-purge),
source snapshot `1ef536a6df80e09db1d488bc5b5dd37a0c36548c`, licensed under the
MIT License. The full license text is in [`LICENSE`](LICENSE); the original
copyright holder is 小杨. The pi persona is rewritten to keep pi-permission
deny/ask, plan approval, sandbox and OS boundaries authoritative; reference
`hooksDenyBypass` and host-patch behavior are not ported.

The pi-native hooks, private `pi-jailbreak` home stores, commands, archive
parsers, and tests in this repository are a standalone implementation. They do
not load or depend on that project or on any DSH runtime.
