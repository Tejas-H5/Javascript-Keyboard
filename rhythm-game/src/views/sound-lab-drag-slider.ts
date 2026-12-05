import {
    imCompactLinearDragSlideInteraction,
    imCompactLinearDragSlideInteractionStateFeedback
} from "app-components/drag-slider-interaction";
import { ImCache, imdom } from "imcf";
import { clamp, gridsnapRound } from "utils/math-utils";

export function imParameterSliderInteraction(
    c: ImCache,
    min: number,
    max: number,
    step: number,
    val: number,
    defaultValue: number,
): { val: number } | null {
    let initialVal = val;

    let isDragging = false;

    const state = imCompactLinearDragSlideInteraction(c, val, min, max);
    if (state.isDragging) {
        isDragging = true;
        val = state.draggedValue;
    }
    imCompactLinearDragSlideInteractionStateFeedback(c, state);

    if (isDragging) {
        val = gridsnapRound(val, step);
        val = clamp(val, min, max);

        const mouse = imdom.getMouse();
        if (imdom.hasMousePress(c) && mouse.rightMouseButton) {
            // Reset to default value on rightclick
            mouse.ev?.preventDefault();
            val = defaultValue;
        }
    }

    if (val !== initialVal) {
        return { val };
    }

    return null;
}
