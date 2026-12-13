# Third-party skills

Installed 2026-11-24. Copies live in both `.agents/skills` and `.claude/skills`.

| Skills | Source | Commit | Licence |
|---|---|---|---|
| impeccable | https://github.com/pbakaus/impeccable | b49177d | Apache-2.0 |
| animate, animation-performance, animation-vocabulary, apple-design, ask-emil, ask-sonner, break-ui, choreograph, emil-design-eng, find-animation-opportunities, gestures, improve-animations, learn-taste, pick-ui-library, prototype, remove-animations, review-animations | https://github.com/emilkowalski/skills | 64eb3de | MIT |
| hallmark (in `.claude/skills` only, added 2026-12-03) | https://github.com/Nutlope/hallmark | version 2.0.0 | MIT |

Not installed from emilkowalski/skills: animate-expo, mobile-native, write-swift (React Native, phone and Swift work; not used in this desktop app).

Impeccable's launcher (`scripts/impeccable`, `scripts/impeccable.cmd`) downloads a pinned engine binary from the project's GitHub releases on first use, checks it against `scripts/engine-checksums.txt`, and caches it in `~/.impeccable`. Set `IMPECCABLE_BIN` to use a preinstalled binary instead.
