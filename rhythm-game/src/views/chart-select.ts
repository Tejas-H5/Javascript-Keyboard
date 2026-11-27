import { imButtonIsClicked } from "components/button.ts";
import { imLine, LINE_VERTICAL } from "components/im-line.ts";
import { el, im, ImCache, imdom } from "imcf";
import { BLOCK, COL, imui, NA, PERCENT, PX, ROW, scrollIntoViewVH, STRETCH } from "imcf/im-ui";
import { playAll, playFromCursor, setPlaybackSpeed, startPlaying, stopPlayback } from "state/playing-pausing.ts";
import { CHART_STATUS_READONLY, FRACTIONAL_UNITS_PER_BEAT, isBundledChartId } from "state/sequencer-chart.ts";
import { getCurrentChartOrNullIfLoading } from "state/sequencer-state.ts";
import { ChartSelectState, getCurrentChartMetadata } from "state/ui-state.ts";
import { assert } from "utils/assert.ts";
import { Done, DONE, Then } from "utils/async-utils.ts";
import { clamp, lerp } from "utils/math-utils.ts";
import {
    GlobalContext,
    playKeyPressForUI,
    setCurrentChartMeta,
    setViewEditChart,
    setViewPlayCurrentChart,
    setViewSoundLab,
    setViewStartScreen
} from "./app.ts";
import { imHoverable } from "./button.ts";
import { imGameplayContainerBegin, imGameplayContainerEnd } from "./gameplay-elements.ts";
import { imGameplayKeyboard, newGameplayState, recomputeGameplayStuff } from "./gameplay.ts";
import { cssVarsApp } from "./styling.ts";
import { setPlaybackVolume } from "dsp/dsp-loop-interface.ts";

function handleChartSelectKeyDown(ctx: GlobalContext, s: ChartSelectState): boolean {
    if (!ctx.keyPressState) return false;

    const { key, keyUpper, listNavAxis } = ctx.keyPressState;

    const currentChart = getCurrentChartOrNullIfLoading(ctx);

    if (currentChart && keyUpper === "E") {
        setViewEditChart(ctx);
        return true;
    }

    if (keyUpper === "K") {
        // But, maybe this should be the selected chart?
        setViewSoundLab(ctx);
        return true;
    }

    if (currentChart && key === "Enter") {
        // UI sound effect - confirm
        // TODO: we can't do this because it breaks everything xDDDDD - for now we do this, then timeout the playing of the chart.
        playKeyPressForUI(ctx, 0.5);

        setTimeout(() => {
            if (currentChart.timeline.length === 0) {
                setViewEditChart(ctx);
            } else {
                setViewPlayCurrentChart(ctx);
            }
        }, 40);

        return true;
    }

    if (key === "Escape") {
        setViewStartScreen(ctx);
        return true;
    }

    if (listNavAxis !== 0) {
        moveChartSelection(ctx, listNavAxis, () => DONE);
        return true;
    }

    return false;
}

export function moveChartSelection(ctx: GlobalContext, listNavAxis: number, cb: Then<void>): Done {
    if (listNavAxis === 0) return cb();

    const availableCharts = ctx.repo.charts.allChartMetadata;
    if (availableCharts.length === 0) return cb();

    const meta = getCurrentChartMetadata(ctx);
    if (!meta) {
        return setCurrentChartMeta(ctx, availableCharts[0], cb);
    } 

    const idx = availableCharts.indexOf(meta);
    assert(idx !== -1);

    const newIdx = clamp(idx + listNavAxis, 0, availableCharts.length - 1);
    return setCurrentChartMeta(ctx, availableCharts[newIdx], () => {
        // UI sound effect
        const keyboardPitch = newIdx / availableCharts.length;
        const lowPitch = 0.2;
        const highPitch = 0.8;
        playKeyPressForUI(ctx, lerp(lowPitch, highPitch, 1 - keyboardPitch));
        return cb();
    });
}

export function imChartSelect(c: ImCache, ctx: GlobalContext) {
    const s = ctx.ui.chartSelect;

    const availableCharts = ctx.repo.charts.allChartMetadata;
    const currentChart = getCurrentChartOrNullIfLoading(ctx);

    imui.Begin(c, COL); imui.Flex(c); {
        imui.Begin(c, ROW); imui.Align(c, STRETCH); imui.Flex(c); {
            imui.Begin(c, COL); imui.Size(c, 30, PERCENT, 0, NA); imui.Justify(c); imui.Gap(c, 10, PX); {
                imui.Padding(c, 5, PX, 5, PX, 5, PX, 5, PX,);

                const scrollContainer = imui.Begin(c, COL); imui.Flex(c); imui.ScrollOverflow(c, true); {
                    if (im.If(c) && availableCharts.length > 0) {
                        const lastSelected = im.GetInline(c, imChartSelect) ?? im.Set(c, { id: 0 });

                        im.For(c); for (let i = 0; i < availableCharts.length; i++) {
                            const metadata = availableCharts[i];
                            const chartSelected = s.currentChartMeta === metadata;

                            const root = imui.Begin(c, ROW); imui.Gap(c, 5, PX); imui.Align(c); {
                                imui.Bg(c, cssVarsApp.bgTransparent);

                                const animState = im.GetInline(c, imChartSelect) ??
                                    im.Set(c, { scale: 0 })

                                const dt = im.getDeltaTimeSeconds(c);
                                if (chartSelected) {
                                    animState.scale = lerp(animState.scale, 2, dt * 10);
                                } else {
                                    animState.scale = lerp(animState.scale, 1, dt * 10);
                                }

                                if (im.IsFirstRender(c)) imdom.setStyle(c, "transformOrigin", "center left")
                                if (im.MemoF(c, animState.scale)) imdom.setStyle(c, "transform", `scale(${animState.scale})`);

                                imHoverable(c, chartSelected);
                                if (imdom.hasMouseOver(c)) {
                                    if (lastSelected.id !== metadata.id) {
                                        lastSelected.id = metadata.id;
                                        setCurrentChartMeta(ctx, metadata, () => DONE);
                                    }
                                }

                                const chartSelectedChanged = im.Memo(c, chartSelected);
                                if (chartSelectedChanged && chartSelected) {
                                    scrollIntoViewVH(scrollContainer, root, 0.5);
                                }

                                imdom.Str(c, metadata.name);
                                if (currentChart && imdom.hasMousePress(c)) {
                                    setViewPlayCurrentChart(ctx);
                                }

                                imui.Flex1(c);

                                imdom.Str(c, isBundledChartId(metadata.id) ? "[bundled]" : "");
                            } imui.End(c);
                        } im.ForEnd(c);
                    } else {
                        im.IfElse(c);
                        imui.Begin(c, BLOCK); {
                            // We have react-suspense at home. xD
                            // Actually we don't. I'm pretty sure it can be done though, but prob not worth the effort yet.
                            // It is a combination of pushing promises onto a global state stack,
                            // and then rendering the loading component to a background node while we evaluate the promises,
                            // and then switch the fallback out with the final component once the promises have loaded.
                            // I simply can't be bothered implementing it because I don't need it.
                            // The API would be similar to im.If()/im.IfElse()/im.IfEnd() but without
                            // an actual if statement. 
                            imdom.Str(c, "Loading...");
                        } imui.End(c);
                    } im.IfEnd(c);
                } imui.End(c);

                imui.Begin(c, ROW); imui.Gap(c, 5, PX); imui.Align(c); {
                    if (im.If(c) && currentChart) {
                        if (im.If(c) && currentChart.timeline.length === 0) {
                            imdom.Str(c, "Empty chart");
                        } else {
                            im.IfElse(c);

                            if (imButtonIsClicked(c, "Play")) {
                                setViewPlayCurrentChart(ctx);
                            }
                        } im.IfEnd(c);

                        if (imButtonIsClicked(c, "Edit")) {
                            setViewEditChart(ctx);
                        }
                    } else {
                        im.IfElse(c);

                        imui.Begin(c, BLOCK); {
                            imdom.Str(c, "Loading....");
                        } imui.End(c);
                    } im.IfEnd(c);

                    imui.Begin(c, BLOCK); imui.Flex(c); imui.End(c);

                    if (imButtonIsClicked(c, "Back")) {
                        setViewStartScreen(ctx);
                    }

                    if (imButtonIsClicked(c, "Keyboard")) {
                        // But, maybe this should be the selected chart?
                        setViewSoundLab(ctx);
                    }
                } imui.End(c);

            } imui.End(c);

            if (im.If(c) && currentChart) {
                const bundled = currentChart._savedStatus === CHART_STATUS_READONLY;
                imui.Begin(c, COL); imui.Flex(c); {
                    imui.Begin(c, COL); imui.Padding(c, 10, PX, 10, PX, 10, PX, 10, PX); imui.Bg(c, cssVarsApp.bgTransparent); {
                        imdom.ElBegin(c, el.H2); {
                            imui.Begin(c, ROW); {
                                imui.Begin(c, ROW); {
                                    imdom.Str(c, currentChart.name);
                                } imui.End(c);

                                imui.Begin(c, BLOCK); imui.Flex(c, 1); imui.End(c);

                                imui.Begin(c, ROW); {
                                    imdom.Str(c, "<Artist Name>");
                                } imui.End(c);

                                imui.Begin(c, BLOCK); imui.Flex(c, 1); imui.End(c);

                                imui.Begin(c, ROW); {
                                    imdom.Str(c, bundled ? "[Bundled]" : "Some player");
                                } imui.End(c);
                            } imui.End(c);
                        } imdom.ElEnd(c, el.H2);

                        imui.Begin(c, BLOCK); {
                            if (im.IsFirstRender(c)) {
                                imdom.setStyle(c, "whiteSpace", "pre-wrap");
                            }

                            imdom.Str(c, "<Artist name>\n<View link> | <purchase link>\nI made this map because blah blah blah balh. blah blah blah. I hope you like it!");
                        } imui.End(c);
                    } imui.End(c);

                    imui.Begin(c, BLOCK); imui.ZIndex(c, -100); {
                        imui.Absolute(c, 0, PX, 0, PX, 0, PX, 0, PX)

                        const chartChanged = im.Memo(c, currentChart);

                        let gameplayState = im.Get(c, newGameplayState);
                        let changed = false;
                        if (!gameplayState || chartChanged) {
                            gameplayState = im.Set(c, newGameplayState(ctx.keyboard, currentChart));
                            changed = true;
                        }
                        recomputeGameplayStuff(ctx, gameplayState, im.getDeltaTimeSeconds(c));
                        if (changed) {
                            // playAll(ctx, { isUserDriven: false });
                            stopPlayback(ctx)
                            setTimeout(() => {
                                playFromCursor(ctx);
                                setPlaybackSpeed(ctx, 1);
                            }, 10)
                        }

                        imGameplayContainerBegin(c, true); {
                            imGameplayKeyboard(c, ctx, gameplayState, null);
                        } imGameplayContainerEnd(c);
                    } imui.End(c);
                } imui.End(c);
            } else {
                im.IfElse(c);

                imui.Begin(c, BLOCK); {
                    imdom.Str(c, "Loading....");
                } imui.End(c);
            } im.IfEnd(c);
        } imui.End(c);
    } imui.End(c);

    if (!ctx.handled) {
        ctx.handled = handleChartSelectKeyDown(ctx, s);
    }
}
