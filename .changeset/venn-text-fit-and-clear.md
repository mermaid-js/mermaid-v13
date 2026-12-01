---
'@mermaid-js/diagram-venn': patch
---

fix: keep venn text nodes inside their exact region outlines (lifting cramped area labels and shrinking per-area text down to `20s` when needed, with a `VENN_REGION_TOO_SMALL` warning at the floor) and prevent text nodes of neighbouring areas from overlapping (#1449).
