### Code of Conduct

Please note that this project is released with a [Contributor Code of Conduct](CODE_OF_CONDUCT.md).
By participating in this project you agree to abide by its terms.

### CLA

We ask that you sign our
[Contributor License Agreement](https://posit.co/individual-contributor-agreement/) before we accept
a contribution, such as via a pull request. When you open a PR, you will automatically be asked to
sign the CLA via a [GitHub Action](workflows/cla.yml).

### Pull requests from forks

If you open a pull request from a fork, the `required-tests` check will fail. This is expected because our full test suite (unit, extension host, and end-to-end tests) runs with test credentials that we cannot share with forks for security reasons. You don't need to do anything to fix this.

What happens next:

- A maintainer reviews your pull request. They may ask you for changes, run the full test suite on your changes, or both.
- After the review, your changes merge in one of two ways:
  - The maintainer merges your pull request.
  - The maintainer copies your commits to a branch in this repository and opens a new pull request from it. They then close your pull request without merging it. Your commits keep you as their author, so the change is still credited to you.

When you push new commits, a maintainer will read the new changes and run the tests again. If you can, push related changes together instead of in many small pushes.

### Before you start a large change

If you plan a large change or a change that makes design decisions (such as new UI, new settings, or a change to how a feature behaves), please post a [discussion](https://github.com/posit-dev/positron/discussions) or comment on the related issue first. We can tell you early whether the change fits our plans and how we would approach it. This saves you work on a pull request that we might not be able to accept, and applies whether or not you use AI tools.

### Using AI tools

You can use AI tools, such as coding assistants and agents, to help you develop a contribution, but you are responsible for the entire contribution, just the same as if you wrote all of it yourself:

- For a large change or any design decisions, start a discussion first, as described in [Before you start a large change](#before-you-start-a-large-change).
- Read and understand every line before you open the pull request. Be ready to explain any part of it in the review.
- Test the changes by hand, and share with us what you verified yourself. Do not rely on our CI to find problems that you can surface locally.
- Share at least one screenshot of Positron that shows your changes.
- Positron is available for macOS, Linux, and Windows. State which platform(s) you have tested your change on.
- If an AI tool wrote a large part of the code, say so in the pull request description, and tell us which parts.
- Write the pull request description and your replies to review comments yourself, or check them carefully if they are generated. Keep them short and specific to the change.

We are a small team, and when we merge a contribution, we maintain that code moving forward. An AI tool can make a large change quickly, but we still must review every line; sometimes the review can take more time than it took to generate the new code. We may close a pull request that is too costly to review and iterate on, even when it is well-intentioned. We may also close a pull request without a full review if it looks like the output of a tool that the author did not review, or if the author cannot answer questions about it.
