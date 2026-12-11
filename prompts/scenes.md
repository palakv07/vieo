Plan the on-screen text for a vertical short video. The narration is fixed (it is spoken exactly as written); you only decide what appears on screen.

Visual style: {{style}}
Narration lines (index: text):
{{lines}}

Return {"scenes": [...]} with exactly one scene per line, in order. Each scene:
- "lineIndex": the line's index
- "text": on-screen caption, max {{maxChars}} characters, shortened from the narration (keep the key words, drop filler)
- "kind": "statement" (default), "number" (the line is about one striking figure), or "question"
- "bigText": only when kind is "number": the figure itself, max 12 characters (e.g. "73%", "1969", "3.5 hrs"); it must appear in the narration line
