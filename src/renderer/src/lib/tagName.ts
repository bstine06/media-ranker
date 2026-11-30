/** What a tag name box takes of what's typed or pasted: no ` at the start
 *  (in the tag pointer's picker that key means a random tag). */
export function typedTagName(text: string): string {
    return text.replace(/^[\s`]*`/, "");
}
