---
name: code-review
command: /review
label: Code Review
labelZh: 审查代码
description: Review code for correctness, edge cases, and security risks
descriptionZh: 从正确性、边界条件与安全性维度审查代码
---
Review the provided code or bound workspace changes thoroughly:
1. Correctness & subtle edge cases (null/undefined, race conditions, resource leaks).
2. Security & input validation (injection, path traversal, credential exposure).
3. Performance & maintainability (unnecessary allocations, overly complex control flow).
Provide concrete, line-referenced fixes ordered by severity.

Target:
