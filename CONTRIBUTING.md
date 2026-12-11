<!-- Begin Positron -->

## Extensions

Positron is a highly extensible IDE. Its foundation is implemented in [`src`](src), but much of the core functionality is provided through [`extensions`](extensions).

Positron provides the following built-in extensions:

- [**R**](extensions/positron-r), the Positron extension for the R programming language powered by [ARK](https://github.com/posit-dev/ark/tree/main/crates/ark) (an R kernel -- our Rust-based kernel for R) which is built on top of our [Amalthea](https://github.com/posit-dev/ark/tree/main/crates/amalthea) Jupyter kernel framework and the open source [tower-lsp](https://github.com/ebkalderon/tower-lsp) LSP framework
- [**Python**](extensions/positron-python), the Positron extension for the Python programming language, a fork of [Microsoft's Python VSCode extension](https://github.com/microsoft/vscode-python) built on top of the open source Python-based kernel [IPyKernel](https://github.com/ipython/ipykernel) and [Jedi Language Server](https://github.com/pappasam/jedi-language-server)
- [**Zed**](extensions/positron-zed), the Positron extension for a test-bed language, intended for fast simulations primarily to aid UI development

## Pull Requests from Forks

We welcome pull requests from forks. A few things work differently for them:

- **The `required-tests` check fails on your PR. This is expected, and you do not need to fix it.** The full test suites (unit, extension host, and end-to-end) run with credentials for services that the tests use. For security reasons, we do not run them automatically on code from a fork. The checks that need no credentials still run on your PR.
- **A maintainer runs the full tests for you.** After a maintainer reviews your change, they do one of two things, and they tell you which:
  - They run the full tests on the exact commit of your PR, and merge your PR when the tests pass.
  - They copy your commits to a branch of this repository and open a new PR from it. Your commits keep you as the author. The maintainer then closes your PR, and the new PR is the one that merges.
- **Each new push needs a new manual test run.** If you can, push your changes together and not one at a time.

<!-- End Positron -->
