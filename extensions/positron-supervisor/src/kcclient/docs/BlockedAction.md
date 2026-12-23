# BlockedAction

What to do with an idle, disconnected session that cannot be suspended: `keep` leaves it running and tries again later, `stop` saves what it can, stopping child processes and skipping objects that cannot be saved, and stops the session if it still cannot be suspended

## Enum

* `Keep` (value: `'keep'`)

* `Stop` (value: `'stop'`)

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
