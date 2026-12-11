A deterministic video renderer failed on this scene specification. Propose minimal fixes to the spec (not code).

Renderer error output (last lines):
{{error}}

Scenes (index: text | kind | bigText | fontScale):
{{scenes}}

Return {"patches": [{"sceneIndex": int, "field": "text"|"bigText"|"fontScale"|"kind", "value": ...}]}. Typical causes: empty text, extremely long text, unusual characters. Use at most 8 patches. If the error looks unrelated to the scene content (missing binary, disk, permissions) return {"patches": []}.
