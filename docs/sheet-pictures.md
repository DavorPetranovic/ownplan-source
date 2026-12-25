# Taking sheet pictures from a script

A 3D view on a sheet prints as lines or as a picture (Properties > Print as). A script that writes a
project file asks for a picture by giving the placed drawing a `picture`:

```js
sheet.viewports.vp1 = {
  id: 'vp1', viewId: 'view_3d', number: '1',
  sheetRect: { x: 20, y: 60, w: 300, h: 200 }, // paper mm, y up: the picture's frame
  picture: {},                                 // print as a picture, not taken yet
};
```

The picture itself needs a graphics card, so a browser takes it: open the project in the dev server with
any browser driver and run `await window.__caddPictures.update()`. It takes every picture that is missing or
out of date and resolves with how many it took; `window.__caddPictures.job.getState().job` holds the progress.
All of them go into the project together at the end, as one undo step. One that cannot be taken is left as it
was and named in `window.__caddStore.getState().notice`. A view set to Parallel is taken in parallel, at the
view's scale on paper.
Save the project afterwards (`window.__caddStore.getState().exportSaveObject()` gives it as an object).
A picture rendered elsewhere can be stored directly: `model.pictures.p1 = { id: 'p1', image: { mime:
'image/jpeg', data: '<base64>', width, height }, of: '' }` with `picture: { id: 'p1' }` on the drawing.

A plan, section or elevation takes `center`, the drawing point at the middle of its frame: `[x, y]` in
model mm on a plan, `[across, up]` on a section or elevation.
