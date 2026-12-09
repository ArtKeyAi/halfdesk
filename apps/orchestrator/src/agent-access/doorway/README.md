# The doorway that ships with the app

`halfdesk-mcp.mjs` is a copy of the file of the same name in
[ArtKeyAi/halfdesk-mcp](https://github.com/ArtKeyAi/halfdesk-mcp), the npm package `halfdesk-mcp`. That repository is its
source of truth. The orchestrator bundles this copy (`?raw`) and writes it to `<userData>/agents/halfdesk-mcp.mjs`, where
"Connect an agent" points the agents' config (run by the app's own binary with `ELECTRON_RUN_AS_NODE=1`).

To update it, copy the file from a tagged release of halfdesk-mcp, unchanged, and run the agent-access tests.
