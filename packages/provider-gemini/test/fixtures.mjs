// SIDE is one node object referenced from two properties.
const SIDE = { type: 'string', enum: ['left', 'right', ''] };

export const SCHEMA = {
    type: 'object',
    properties: {
        size: { type: 'string', enum: ['small', 'large', ''] },
        label: { type: 'string' },
        parts: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    finish: { type: 'string', enum: ['', 'matte', 'gloss'] },
                    shade: { type: 'string', enum: ['none', 'dark'] }
                },
                required: ['finish'],
                propertyOrdering: ['finish', 'shade']
            }
        },
        mark: { anyOf: [{ type: 'string', enum: ['x', ''] }, { type: 'null' }] },
        tags: { type: 'array', items: { type: 'string', enum: ['hot', 'cold', ''] } },
        tone: { type: ['string', 'null'], enum: ['soft', ''] },
        front: SIDE,
        back: SIDE,
        blank: { type: 'string', enum: [''] }
    },
    required: ['size', 'parts', 'blank']
};

export const STAND_IN = '""';

// The stand-in "" is already an enum value, and one anyOf branch is rewritten while the other is not.
export const CLASH = {
    type: 'object',
    properties: {
        pick: { anyOf: [{ type: 'string', enum: ['', 'a'] }, { type: 'string', enum: [STAND_IN, 'b'] }] }
    }
};

/** A tool whose parameters already use the base stand-in as an enum value, so its stand-in differs from SCHEMA's. */
export const TOOL = {
    name: 'paint',
    description: 'Paints one part.',
    parameters: {
        type: 'object',
        properties: {
            finish: { type: 'string', enum: ['', 'matte', STAND_IN] },
            note: { type: 'string' },
            layers: { type: 'array', items: { anyOf: [{ type: 'string', enum: ['base', ''] }, { type: 'null' }] } },
            grip: { type: 'object', properties: { tone: { type: 'string', enum: ['', 'warm'] }, memo: { type: 'string' } } }
        },
        required: ['finish']
    }
};

export const TOOL_STAND_IN = `${STAND_IN}1`;

/** A tool without an empty enum value. */
export const PLAIN_TOOL = {
    name: 'look',
    description: 'Looks.',
    parameters: { type: 'object', properties: { side: { type: 'string', enum: ['left'] } } }
};

/** A response to SCHEMA with the stand-in at every rewritten position, in `label` and in `shade`. */
export const RAW = String.raw`{
  "size": "\"\"",
  "label": "\"\"",
  "parts": [{"finish": "\"\"", "shade": "\"\""}, {"finish": "matte", "shade": "dark"}],
  "mark": "\"\"",
  "tags": ["hot", "\"\"", "cold"],
  "tone": "\"\"",
  "front": "\"\"",
  "back": "\"\"",
  "blank": "\"\""
}`;

export const EXPECTED = String.raw`{
  "size": "",
  "label": "\"\"",
  "parts": [{"finish": "", "shade": "\"\""}, {"finish": "matte", "shade": "dark"}],
  "mark": "",
  "tags": ["hot", "", "cold"],
  "tone": "",
  "front": "",
  "back": "",
  "blank": ""
}`;
