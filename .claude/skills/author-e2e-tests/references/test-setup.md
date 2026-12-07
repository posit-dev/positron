# Test Setup

In a freshly cloned repository without previous build artifacts or build
daemons running, the following steps will prepare the machine to run tests:

```
# Install Node packages (node_modules) for Positron itself.
pnpm install

# Install the e2e test dependencies: test/e2e is a separate pnpm install root that the root
# install doesn't cover. Re-run it when test/e2e/pnpm-lock.yaml changes.
pnpm --dir test/e2e install

# Compile Positron and install Electron.
pnpm exec npm-run-all --max-old-space-size=8192 -p compile electron

# Install Playwright and dependencies
pnpm exec playwright install --with-deps

# Install dependencies required to launch Positron, such as bootstrapped extensions
pnpm run prelaunch
```

See also the Positron E2E Test Guide in test/e2e/README.md for other setup
help, including required environment variables.

If you run into trouble, it may be helpful to look at the Github workflows to
see how they prepare fresh environments for running tests; for example
`.github/workflows/test-e2e-ubuntu.yml` in the private repo `posit-dev/positron-builds`,
where the test lanes run.


