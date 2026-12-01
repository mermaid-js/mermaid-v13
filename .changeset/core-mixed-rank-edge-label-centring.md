---
'@mermaid-js/core': patch
---

fix: in a label rank mixing single-headed edges with head-less, double-headed, or opposite-direction edges, each single-headed label now centres along its own visible line while head-less and double-headed labels stay midway between the nodes (D820, #1318).
