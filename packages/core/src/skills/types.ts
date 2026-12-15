// What a skill is, without how it is loaded, so browser code can use the types.

export interface SkillRule {
  /** The id in the heading, such as `keywords-upper`. */
  id: string;
  /** The heading's text after the id. */
  title: string;
  /** The rule's body: what it asks, with examples. */
  text: string;
}

export interface Skill {
  /** The folder name, which the frontmatter's `name` must match. */
  name: string;
  description: string;
  /** The `#` heading, or the name. */
  title: string;
  /** The prose before the first rule. */
  intro: string;
  rules: SkillRule[];
}
