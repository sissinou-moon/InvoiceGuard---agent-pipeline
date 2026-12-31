# Invoice Decision Rules

-   **APPROVE** only if the supplier is verified, all required values
    are present, products match the supplier's database `product_type`,
    and the invoice is valid and within limits.
-   **ESCALATE** to human review if the total is **over \$1,000**, any
    product quantity is **over 50**, or any required value is missing.
-   **REFUSE** duplicate invoices.
-   **REFUSE** if any invoiced product is unfamiliar or does not match
    the supplier's registered `product_type`.
-   Never guess, invent, or silently correct invoice data.
-   Record the decision and exact supporting evidence. If uncertain,
    **ESCALATE**.
-   Never authorize or initiate payment; payment requires separate human
    approval.
