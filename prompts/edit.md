The channel owner reviewed a rendered video and replied with an edit request. Translate it into precise changes to the scene specification.

Request from the owner:
"""
{{request}}
"""

Current scenes (index: narration | on-screen text | kind | bigText):
{{scenes}}

Return {"patches": [...], "understood": boolean, "note": string}.
Each patch is {"sceneIndex": int, "field": "narration"|"text"|"bigText"|"kind"|"fontScale", "value": ...}.
Set "understood" to false (with a note asking for clarification) if the request is ambiguous or asks for something a text-and-voice video cannot do. Do not change facts unless the owner explicitly supplies the corrected fact.
