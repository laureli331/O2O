package authz.user

request_for(path, entrypoint, subject) := {
	"request": {"path": path},
	"cloudbase": {"entrypoint_type": entrypoint, "resource_type": "functions"},
	"subject": {"auth_type": subject},
}

test_denies_cleanup_for_all_client_subjects if {
	every subject in ["user", "administrator", "anonymous"] {
		result := deny with input as request_for("/v1/functions/sp09IdentityReceiptJob", "tcbopenapi", subject)
		result == {"receipt cleanup is scheduled"}
	}
}

test_denies_cleanup_subpath if {
	result := deny with input as request_for("/v1/functions/sp09IdentityReceiptJob/subpath", "tcbopenapi", "user")
	result == {"receipt cleanup is scheduled"}
}

test_leaves_other_functions_and_native_timer_unmatched if {
	every path in ["/v1/functions/sp09IdentityWithdrawal", "/v1/functions/sp09IdentityReceiptJobOther"] {
		result := deny with input as request_for(path, "tcbopenapi", "user")
		count(result) == 0
	}
	timer := deny with input as request_for("/v1/functions/sp09IdentityReceiptJob", "timer", "administrator")
	count(timer) == 0
}
