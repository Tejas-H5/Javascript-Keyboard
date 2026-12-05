# 2026-12-06 value sliders

Something I wanted to add to this game is this idea that you can collect different kinds 
    of keyboards as you go around completing levels.
Each keyboard would have its own set of keys that potentially, could each be configured 
    to have a completely different sound profile
In order to experiment with sound design, I've built a bit of an effect rack editor. 
I took inspiration from those synthse where there are a bunch of input/output pins that
    you connect with wires.
The UI could be more visual on a lot of the effects, but the most important requirement is
    that I can drive every value either manually, OR via the output of another effect
    in the effect rack.

Rather than talking the effects themselves, or sound design, or the UI, this log will
    be specifically about the slider interaction for the case where a value is a constant
    that is driven manually. 
This is another one of those things that I have spent more time on than I 
    probably should have.

I did *not* want this to be a text input that I type into - rather I want it to be something
    I tweak and play around with in realtime.
The first design was just a drag interaction on the number itself.
Dragging left and right on the number would make the number go up or down, and
    the sensitivity of the operation was proportional to how big the number already was.
I also added a 'shift' option in there to drop down the sensitivity by 0.001 as needed,
    for very fine twiddling.
This turns out to be useful -  the `attack` parameter of an ADSR envelope for example is 
    highly sensitive to how short the attack is. 
A value of 0.0005 is audibly different from a value of 0.0020. 
    (Although now that I think about it, maybe that is actually a problem in and of itself?)

On web, I quickly run into an issue - my cursor cannot infinitely move left or right!
In `Blender` for example, they can just wrap your mouse to the other side of the UI 
you're in to get around this problem, but I couldn't find a way to do this on the web.
Even if we solved this problem some other way (I've just asked AI again and I'm told that 
    `canvas` has a `requestPointerLock` method that could similarly be used to lock the 
    cursor in place), my mouse cant keep moving infinitely horizontally. 

It occured to me that I could use a rotation based approach - by dragging my mouse in circles
    around a particular point, I could infinitley move a particular number. 
Both approaches have a second problem - if I want a very specific number, like 0.05 for example,
    it's very fiddly to set it.
I wondered if there was a way to do this without resorting to a text input. 
What I came up with, is splitting up the circle into 10, and each time I
    drag from one segment into another, the number increments by the 'snap factor'.
The snap factor is a power of 10, and it's based on how far away the cursor is from the
    center of where the drag started.
Move the mouse further away from the center and draw larger circles to move the value faster.
This seemed to solve the infinite drag problem and the number setting problem pretty well.

At least, that is what I thought, untill I came back to this project after a 6 or so 
    month break.
The solution to fix the number finding problem added a new constraint - making the 
    number move exactly how I wanted it to move now required a very high degree of precision 
    with my mouse aim.
If I wasn't drawing perfect circles, my number would increment/decrement by an amount
    I wasn't expecting. 
This is no good. 

After trying out the linear drag again (the code was always there, such that I could toggle
    between it and the circle drag), it felt a lot more intutitive.
I'm now of the opinion that being unable to drag infinitely is an acceptable tradeoff
    for more intuitive dragging.
The number finding problem remains, but I was able to solve it in a similar way:

```ts
const distanceFromDragAxis = Math.abs(s.startMouseY - mouse.y) / 60;
const incrementPower = Math.floor(distanceFromDragAxis) - 5;
s.increment = Math.pow(10, incrementPower);
```

Here, `s.increment` is both the rate at which our slider drags the value AND the
    'grid snap' for the number.
