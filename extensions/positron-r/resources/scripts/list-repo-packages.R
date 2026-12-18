# ----------------------------------------------------------------------------------------
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
# ----------------------------------------------------------------------------------------

# Reads the package index of a running R session's repositories, from a
# separate process, so the session never waits on the network.
#
# Reads the session's configuration (a deparsed list) from stdin and prints
# tab-separated records between a header line and an end line:
#
#   positron-repo-index<TAB>1
#   available<TAB><package>                    every package the repositories offer
#   outdated<TAB><package><TAB><repos version>   installed packages with a newer version
#   outdated-error<TAB><message>               the outdated check failed
#   positron-repo-index-end

cfg <- eval(parse(file("stdin")))
.libPaths(cfg$lib)
options(cfg$options)
options(repos = cfg$repos)

repos <- cfg$repos
if (isTRUE(cfg$pak)) {
  # pak installs from these repos, which add Bioconductor to the configured ones.
  repos <- tryCatch(
    {
      r <- pak::repo_get()
      stats::setNames(r$url, r$name)
    },
    error = function(e) repos
  )
}
repos <- repos[repos != "@CRAN@"]

ap <- utils::available.packages(contriburl = utils::contrib.url(repos, type = cfg$type))

outdated_error <- NULL
old <- tryCatch(
  {
    old <- utils::old.packages(lib.loc = cfg$lib, available = ap)
    if (!is.null(old)) {
      # Same filter as Ark's pkg_outdated_result(): R >= 4.6 also reports
      # rebuilds of the installed version.
      newer <- package_version(old[, "ReposVer"]) > package_version(old[, "Installed"])
      old <- old[newer, , drop = FALSE]
    }
    old
  },
  error = function(e) {
    outdated_error <<- conditionMessage(e)
    NULL
  }
)

writeLines(c(
  "positron-repo-index\t1",
  sprintf("available\t%s", unique(rownames(ap))),
  if (!is.null(old)) sprintf("outdated\t%s\t%s", old[, "Package"], old[, "ReposVer"]),
  if (!is.null(outdated_error)) sprintf("outdated-error\t%s", gsub("[\t\r\n]+", " ", outdated_error)),
  "positron-repo-index-end"
))
