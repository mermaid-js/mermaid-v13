---
'@mermaid-js/diagram-venn': patch
---

fix: keep venn text nodes inside their region outlines (lifting cramped area labels and shrinking per-area text down to half the default size when needed, with a `VENN_REGION_TOO_SMALL` warning if it still does not fit) and prevent text nodes of neighbouring areas from overlapping (#1449).
