const str = (max = 400, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const int = { type: 'integer', minimum: 0 };

export const hooksSchema = { type: 'object', required: ['hooks'], properties: { hooks: { type: 'array', maxItems: 20, items: { type: 'object', required: ['sourceVideoId', 'pattern', 'hook'], properties: { sourceVideoId: str(200), pattern: str(80), hook: str(200), whyItWorks: { type: 'string', maxLength: 400 } } } } } };

export const strategySchema = { type: 'object', required: ['topic', 'angle', 'rationale', 'searchQueries'], properties: { topic: str(120), angle: str(240), hookId: { type: 'string' }, rationale: str(500), searchQueries: { type: 'array', minItems: 1, maxItems: 4, items: str(120) } } };

export const scriptSchema = { type: 'object', required: ['title', 'lines'], properties: { title: str(160), lines: { type: 'array', minItems: 3, maxItems: 40, items: { type: 'object', required: ['text'], properties: { text: str(400), sources: { type: 'array', items: { type: 'string' } } } } } } };

export const claimsSchema = { type: 'object', required: ['claims'], properties: { claims: { type: 'array', maxItems: 20, items: { type: 'object', required: ['id', 'lineIndex', 'claim', 'searchQuery'], properties: { id: str(10), lineIndex: int, claim: str(400), searchQuery: str(120) } } } } };

export const judgeSchema = { type: 'object', required: ['verdicts'], properties: { verdicts: { type: 'array', items: { type: 'object', required: ['claimId', 'verdict'], properties: {
  claimId: str(10), verdict: { type: 'string', enum: ['supported', 'contradicted', 'unsupported'] },
  evidence: { type: 'array', maxItems: 3, items: { type: 'object', required: ['sourceId', 'quote'], properties: { sourceId: str(10), quote: str(400) } } },
  severity: { type: 'string', enum: ['major', 'minor', 'none'] }, correction: { type: 'string', maxLength: 500 } } } } } };

export const SCENE_KINDS = ['statement', 'number', 'question'];
export const scenesSchema = { type: 'object', required: ['scenes'], properties: { scenes: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', required: ['lineIndex', 'text'], properties: { lineIndex: int, text: str(140), kind: { type: 'string', enum: SCENE_KINDS }, bigText: { type: 'string', maxLength: 14 } } } } } };

const patchItem = (fields) => ({ type: 'object', required: ['sceneIndex', 'field', 'value'], properties: { sceneIndex: int, field: { type: 'string', enum: fields }, value: {} } });
export const frameCheckSchema = { type: 'object', required: ['verdict'], properties: { verdict: { type: 'string', enum: ['ok', 'issues'] }, issues: { type: 'array', items: { type: 'object', required: ['sceneIndex', 'problem'], properties: { sceneIndex: int, severity: { type: 'string', enum: ['major', 'minor'] }, problem: str(300) } } }, patches: { type: 'array', maxItems: 12, items: patchItem(['text', 'bigText', 'fontScale']) } } };
export const repairSchema = { type: 'object', required: ['patches'], properties: { patches: { type: 'array', maxItems: 8, items: patchItem(['text', 'bigText', 'fontScale', 'kind']) } } };
export const editSchema = { type: 'object', required: ['patches', 'understood'], properties: { understood: { type: 'boolean' }, note: { type: 'string', maxLength: 400 }, patches: { type: 'array', maxItems: 12, items: patchItem(['narration', 'text', 'bigText', 'kind', 'fontScale']) } } };

export const captionSchema = { type: 'object', required: ['title', 'description', 'tags', 'coverLineIndex'], properties: { title: str(100), description: str(2000), tags: { type: 'array', minItems: 3, maxItems: 20, items: str(30) }, pinnedComment: { type: 'string', maxLength: 300 }, coverLineIndex: int } };
export const replySchema = { type: 'object', required: ['replies'], properties: { replies: { type: 'array', items: { type: 'object', required: ['commentId', 'action'], properties: { commentId: str(100), action: { type: 'string', enum: ['reply', 'skip'] }, text: { type: 'string', maxLength: 300 } } } } } };
export const lessonSchema = { type: 'object', required: ['rule'], properties: { rule: str(240), hypothesis: { type: 'string', maxLength: 300 } } };
export const remixSchema = { type: 'object', required: ['hooks'], properties: { hooks: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'object', required: ['hook'], properties: { hook: str(200), angle: { type: 'string', maxLength: 240 } } } } } };
