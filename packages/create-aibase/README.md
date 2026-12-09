# @supertoolmarket/create

Create a clean AIBase project template with zero core source code — all platform packages and official plugins are installed as npm dependencies, so you can focus on writing your own business plugins under `plugins/`.

## Usage

```bash
npx @supertoolmarket/create my-app
# or
pnpm create @supertoolmarket my-app
```

## Options

- `--force` / `-f`: Overwrite target directory if it already exists and is not empty
- `--yes` / `-y`: Skip interactive prompts and use defaults (`my-aibase-app`)
- `--help` / `-h`: Show help message

## Local development and releases

From the repository root, generate a fresh standalone app from the current checkout:

```bash
node packages/create-aibase/bin/cli.mjs /tmp/my-aibase-preview -y
```

The generator reads the host sources from `packages/app` and resolves
workspace dependency ranges from each AIBase package manifest. Keep standalone
assets (Docker setup, example environment and hello plugin) in `template/`
and standalone package settings in `standalone.json`. Changes apply on the
next generation. An existing generated app owns its files and lockfile.

For changes inside an AIBase library or official plugin, build the workspace
package and restart the local host. Generated apps normally install their
dependencies from npm. To test unpublished library code in a standalone app,
install the locally packed dependency tarballs in the preview app.

When preparing a scaffold release, run `npm pack` from this package directory.
The prepack hook builds the same template into the archive. Check that any
required dependency releases are available, install and test the archive in a
fresh project, then publish the tested archive with a new scaffold version.
