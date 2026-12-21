# Preview Canvas

Compare live pages and local HTML designs in your coding workspace. Point at a button, ask why it moved, then ask your agent to try another version. Review the result at desktop and phone sizes side by side.

Built by [@zqkra](https://github.com/zqkra) on [Arseniy’s original Canvas](https://x.com/plurvlism/status/2131102978673176705). This is an **unofficial web and server fork** of [T3 Code](https://github.com/pingdotgg/t3code/tree/9950cb66e972a44c61ba609c5a204cb6e194f4e8), independent of T3 Tools, Inc. It is not affiliated with, endorsed by or maintained by T3 Tools, Inc.

## Run locally

Install Git, Node.js 26.14.0 and pnpm 12.26.0. [Download the source ZIP](https://github.com/zqkra/preview-canvas/archive/refs/heads/main.zip) and extract it, or clone the repository.

```sh
git clone https://github.com/zqkra/preview-canvas.git
cd preview-canvas
```

From the extracted or cloned folder, run

```sh
pnpm run canvas:setup
pnpm run canvas
```

Open the **pairing URL** printed in the terminal. Keep it private. The local server uses a separate `.t3` directory in this checkout. Press Ctrl+C to stop. For later sessions run `pnpm run canvas`. Repeat setup after updating.

The web app runs locally in your browser. You need your own signed-in coding agent to apply changes. Chromium may download on first use. Rust is optional for process monitoring. This repository does not ship a desktop installer or a mobile app.

## Try it

1. Add a project you trust and open a thread. Ask your agent to make two standalone HTML designs and link both files in its reply. For example, “Create light.html and dark.html for a homepage with a headline and a See results button. Link both files and explain the layout in two sentences.”
2. Open **Browser** in the right panel. Maximize it and choose **Open in Canvas**. You can also open a website and pin its current appearance as a reference.
3. Choose **Duplicate** on an HTML file, then select **Mobile** on the copy. Each copy is a separate file. Zoom changes the board scale, while the device menu changes the actual layout width.
4. Choose **Add note** to record a decision beside the agent’s explanation. Double-click either text to edit it locally. Press **C** and select an element. Choose **Question** to ask about it or **Change** to request an edit. **Add to message** lets you review several comments before sending.
5. Name both files if you want matching edits. Send the message, open each numbered pin to review the response, then resolve it when you are happy with the result.

A captured website is a read-only reference. Editing requires project files your agent can access. Check changes in your project before committing. See the [Canvas guide](docs/user/browser.md#compare-designs-in-canvas) for live interaction, pinning, keyboard shortcuts and snapshot limits.

See the [performance measurements](docs/user/canvas-performance.md) for loading, idle playback and a repeatable thread benchmark.

Source is distributed under the [MIT license](LICENSE). Upstream [trademarks](TRADEMARK.md) remain with their owners.
