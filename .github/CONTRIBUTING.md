### Code of Conduct

Please note that this project is released with a [Contributor Code of Conduct](CODE_OF_CONDUCT.md).
By participating in this project you agree to abide by its terms.

### CLA

We ask that you sign our
[Contributor License Agreement](https://posit.co/individual-contributor-agreement/) before we accept
a contribution, such as via a pull request. When you open a PR, you will automatically be asked to
sign the CLA via a [GitHub Action](workflows/cla.yml).

### Pull requests from forks

If you open a pull request from a fork, the `required-tests` check will fail. This is expected because our full test suite (unit, extension host, and end-to-end tests) runs with test credentials that cannot be made available to forks. You don't need to do anything to fix this.

What happens next:

- A maintainer reviews your pull request. They may ask you for changes, and/or run the full test suite on your changes.
- After the review, your changes merge in one of two ways:
   - The maintainer merges your pull request.
   - The maintainer copies your commits to a branch in this repository and opens a new pull request from it. They then close your pull request without merging it. Your commits keep you as their author, so the change is still credited to you.

When you push new commits, a maintainer will read the new changes and run the tests again. If you can, push related changes together instead of in many small pushes.

### Using AI tools

You can use AI tools, such as coding assistants and agents, to help you develop a contribution, but you are responsible for the entire contribution, just the same as if you wrote all of it yourself:

- Read and understand every line before you open the pull request. Be ready to explain any part of it in the review.
- Test the changes by hand, and share with us what you verified yourself. Do not rely on our CI to find problems that you can surface locally.
- Share at least one screenshot of Positron that shows your changes.
- Positron is available for macOS, Linux, and Windows. State which platform(s) you have tested your change on.
- If an AI tool wrote a large part of the code, say so in the pull request description, and tell us which parts.
- Write the pull request description and your replies to review comments yourself, or check them carefully if they are generated. Keep them short and specific to the change.

When we merge a contribution, our team maintains that code from then on so we review contributions carefully. We may close a pull request without a full review if it looks like the output of a tool that the author did not review themselves, or if the author cannot answer questions about it.
