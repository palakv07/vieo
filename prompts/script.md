Write a looping short-form video script.

Channel voice: {{voice}}
Topic: {{topic}}
Angle: {{angle}}
Opening hook style to adapt (optional): {{hook}}

Production guide from the channel owner:
{{guide}}

Rules learned from past flops (obey all of them):
{{lessons}}

Hard format rules:
- Exactly {{minLines}} to {{maxLines}} lines. Each line is one spoken sentence or fragment.
- Total length {{minWords}} to {{maxWords}} words across all lines.
- Line 1 is the hook. The LAST line must lead naturally back into line 1 so the video loops.
- Every factual statement (names, dates, numbers, records, causes) must be supported by the numbered sources below. If the sources do not support a fact, do not state it. Do not invent statistics.
- For each line list the ids of the sources that support it in "sources" (empty list if the line makes no factual claim).

Numbered sources (excerpts from pages that were actually retrieved):
{{sources}}

{{feedback}}

Return: "title" (working title) and "lines": an array of objects {"text": string, "sources": [string ids]}.
