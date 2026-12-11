This image is a contact sheet of frames from a vertical (9:16) short video, one frame per scene, labelled with the scene number in reading order (left to right, top to bottom).

Look for problems a viewer would notice: text cut off or overflowing the frame, text too small to read on a phone, unreadable contrast, empty/blank frames, overlapping elements, obvious typos in the on-screen text.

Current scene text (index: text):
{{scenes}}

Return:
- "verdict": "ok" or "issues"
- "issues": [{"sceneIndex": int, "severity": "major"|"minor", "problem": string}]
- "patches": fixes you are confident about, each {"sceneIndex": int, "field": "text"|"bigText"|"fontScale", "value": ...}. fontScale is a number between 0.6 and 1.2. text is max {{maxChars}} characters. Only propose patches for real problems.
