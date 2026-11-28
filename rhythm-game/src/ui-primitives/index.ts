import { ImCache } from "imcf";
import { CENTER, DisplayType, imui } from "imcf/im-ui";


export function imBeginBlock(
    c: ImCache,
    type: DisplayType,
    align   = CENTER,
    justify = CENTER,
) {
    const val = imui.Begin(c, type);
    imui.Align(c, align);
    imui.Justify(c, justify);
    return val;
}

export function imEndBlock(c: ImCache) {
    imui.End(c);
}
