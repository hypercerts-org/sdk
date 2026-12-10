---
"@hypercerts-org/sdk": patch
---

- `removeCollectionItems` stores `items: []` when it removes the last item. Before, it left `items` out.
