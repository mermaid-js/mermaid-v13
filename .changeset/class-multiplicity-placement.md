---
'@mermaid-js/core': patch
---

fix: place class multiplicity (terminal) labels on v12's fixed opposite sides (`startLabelRight` / `endLabelLeft`), measured from the class box at `(25 + marker) / 2` along and `10 + marker / 2` across, flipping to the opposite side when colliding with a label, marker or edge path.
