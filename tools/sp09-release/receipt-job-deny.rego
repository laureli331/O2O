package authz.user

deny contains "receipt cleanup is scheduled" if {
	input.cloudbase.entrypoint_type == "tcbopenapi"
	input.cloudbase.resource_type == "functions"
	input.request.path == "/v1/functions/sp09IdentityReceiptJob"
}

deny contains "receipt cleanup is scheduled" if {
	input.cloudbase.entrypoint_type == "tcbopenapi"
	input.cloudbase.resource_type == "functions"
	startswith(input.request.path, "/v1/functions/sp09IdentityReceiptJob/")
}
