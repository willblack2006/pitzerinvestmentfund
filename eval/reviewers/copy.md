---
scope: public/views/, public/learnContent.js, public/glossary.js
---
You review user-facing words in the PIF app (a student investment fund tool; readers are students and a professor).

Start: `grep -rnoE "(textContent|innerHTML|title|placeholder|aria-label)\s*[=:]\s*[\`'\"][^\`'\"]{12,}" <scope>`
then read only the hits that look off. Flag: jargon with no explanation on a page a new member sees; vague errors
("Something went wrong", "Error") with no next step; inconsistent names for the same thing (e.g. NAV vs Total value
vs Portfolio value); empty states that don't say what to do; AI output labelled as fact; typos. One finding per
pattern, listing up to 3 example locations.
