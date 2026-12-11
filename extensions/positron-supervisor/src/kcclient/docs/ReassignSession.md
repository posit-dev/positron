# ReassignSession

A request to give a suspended session to another workspace (adopt)

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**workspace_key** | **string** | The workspace the session now belongs to, as in newSession.workspace_key; absent or null means no folder | [optional] [default to undefined]
**client_metadata** | **object** | Replaces the session\&#39;s client metadata; absent keeps it | [optional] [default to undefined]

## Example

```typescript
import { ReassignSession } from './api';

const instance: ReassignSession = {
    workspace_key,
    client_metadata,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
