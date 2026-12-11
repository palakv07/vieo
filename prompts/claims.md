Extract every checkable factual claim from this video script. A checkable claim is a statement about the real world that could be true or false: dates, numbers, names, records, causes, comparisons. Ignore opinions, rhetorical questions, calls to action and loop-back lines.

Script (numbered lines):
{{script}}

For each claim return:
- "id": "c1", "c2", ...
- "lineIndex": the 0-based line it comes from
- "claim": the claim restated as one self-contained sentence
- "searchQuery": 3-8 words to find a source that would confirm or refute it

Return {"claims": [...]} with at most {{max}} claims, most important first.
