import { im, ImCache, imdom } from "imcf";
import { BLOCK, cssVars, imui, PX } from "imcf/im-ui";

import { clamp } from "utils/math-utils.ts";

export type CompactLinearDragSlideInteractionState = {
    isDragging: boolean;
    startMouseX: number;
    startMouseY: number;
    lastMouseX: number;
    min: number;
    max: number;
    value: number;
    increment: number;
    decimalPrecision: number;
    // Track our own copy of the value being dragged, so that
    // clamping can be implemented userside properly
    draggedValueInternal: number;
    draggedValue: number;
};

export function imCompactLinearDragSlideInteraction(
    c: ImCache,
    value: number,
    min: number,
    max: number,
): CompactLinearDragSlideInteractionState {
    const s = im.Get(c, imCompactLinearDragSlideInteraction) ?? im.Set(c, {
        isDragging: false,
        lastMouseX: 0,
        startMouseX: 0,
        startMouseY: 0,
        min: 0,
        max: 0,
        value: 0,
        increment: 0,
        decimalPrecision: 0,
        // Track our own copy of the value being dragged, so that
        // clamping can be implemented userside properly
        draggedValue: 0,
        draggedValueInternal: 0,
    });

    s.min = min;
    s.max = max;
    s.value = value;

    if (im.IsFirstRender(c)) {
        imdom.setStyle(c, "cursor", "ew-resize");
    }

    const mouse = imdom.getMouse();
    const blur  = imdom.getBlur();

    let startedDragging = false;

    if (blur || !mouse.leftMouseButton) {
        s.startMouseX = mouse.x;
        s.startMouseY = mouse.y;
        s.isDragging = false;
    } else if (imdom.hasMousePress(c) && mouse.leftMouseButton) {
        startedDragging = true;
    }

    if (startedDragging) {
        s.isDragging = true;
        s.lastMouseX = mouse.x;
        s.draggedValueInternal = value;
        s.draggedValue = value;
    }

    // I'm usually not keen on delta-based drag, since it is incapable of properly tracking the mouse position.
    // But for this specific case I think it is the better option, since there is no visual to track, like how there is on 
    // the slider, for example.
    // It's also useful for mapping the mouse vertical position to the increment.
    if (s.isDragging) {
        mouse.ev?.preventDefault();
        const dragDistance = mouse.x - s.lastMouseX;
        s.lastMouseX = mouse.x;

        const distanceFromDragAxis = Math.abs(s.startMouseY - mouse.y) / 60;
        const incrementPower = Math.floor(distanceFromDragAxis) - 5;
        s.increment = Math.pow(10, incrementPower);
        s.decimalPrecision = Math.max(-incrementPower, 0);

        if (Math.abs(dragDistance) > 0.000001) {
            s.draggedValueInternal += 0.1 * s.increment * dragDistance;
        }

        s.draggedValueInternal = clamp(s.draggedValueInternal, min, max);
        s.draggedValue = s.draggedValueInternal;
        s.draggedValue = s.increment * Math.floor(s.draggedValue / s.increment);
    }

    return s;
}

export function imCompactLinearDragSlideInteractionStateFeedback(
    c: ImCache,
    s: CompactLinearDragSlideInteractionState,
) { 
    if (im.If(c) && s.isDragging) {
        imui.Begin(c, BLOCK); imui.Fixed(c, 0, PX, 0, PX, 0, PX, 0, PX); {
            imui.Begin(c, BLOCK); {
                imui.AbsoluteXY(c, s.startMouseX, PX, s.startMouseY, PX);

                if (im.Memo(c, true)) {
                    // Start off where we were.
                    imdom.setStyle(c, "transform", `translate(-50%, 0)`);
                }

                imui.Begin(c, BLOCK); {
                    imui.Bg(c, cssVars.bg);
                    imdom.Str(c, s.value.toFixed(s.decimalPrecision));
                } imui.End(c);
            } imui.End(c);
        } imui.End(c);
    } im.IfEnd(c);
}
