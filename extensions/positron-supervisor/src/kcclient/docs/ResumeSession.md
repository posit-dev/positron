# ResumeSession

A request to resume a suspended session

## Properties

Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**launch** | [**NewSession**](NewSession.md) |  | [optional] [default to undefined]
**background** | **boolean** | Start loading every object in the background once the session is ready | [optional] [default to undefined]
**client_metadata** | **object** | Replaces the stored client metadata | [optional] [default to undefined]

## Example

```typescript
import { ResumeSession } from './api';

const instance: ResumeSession = {
    launch,
    background,
    client_metadata,
};
```

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)
