# Holtdroid touch mirror

This local Docker Compose setup adds a side-by-side browser view, touch mirroring, a clipboard control and extra Android 16 screen presets to Holtdroid. The presets approximate screen size and layout for devices such as Samsung Galaxy S and Z Fold/Flip and Google Pixel 10 and 11. Use them for layout checks. They model screen geometry and display density.

## Run the two-device setup

Use a Linux Docker host with Android binder support, or the project's [Lima VM setup on Apple Silicon](../../../docs/src/content/docs/start/docker.mdx). Stop any previous dashboard using ports 8080 or 8083 before starting this setup.

From the repository root:

```sh
docker compose -f deploy/docker/touch-mirror/compose.yaml up -d
```

1. Open the [dashboard](http://127.0.0.1:8080) and start two devices, for example a Pixel and a Samsung. Upload and install any APK you want to test through the dashboard.
2. Open the [side-by-side view](http://127.0.0.1:8083). Choose the control phone and follower, then select **Open pair**.
3. Turn on **Mirror touches** on the control phone. Taps, long presses and swipes on its device screen are replayed on the follower. Matching UI labels help taps land on the same control across layouts.
4. For text, use **Phone clipboard** on the phone where you want to paste.

These ports listen on the local host. The deployment has no login and is intended for a trusted local machine. For a VM, forward both ports to your computer's loopback interface.

## Sync the fork

Enable GitHub Actions on the fork, and allow GitHub Actions to create pull requests in the repository's Actions settings. **Sync Holtdroid upstream** checks upstream `main` weekly and can also be run manually. It opens a review pull request if new commits are available. Use a merge commit so the fork retains upstream commit ancestry and the next sync picks up only newer changes. Resolve conflicts on a review branch if the workflow stops. Smoke-test the device pair before merging.
