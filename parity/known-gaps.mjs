// Differences from the hosted Reporting MCP that are understood and accepted.
// The harness marks a mismatch as "known" when it matches an entry here, so
// only new or unexplained differences stand out. `case` is a case id (or
// `report:<id>`), `metric` a regular expression over metric names.
// Keep README.md's "Differences from Arketa's Reporting MCP" in step.

export const KNOWN_GAPS = [
    // Data the Partner API does not have.
    {
        case: "studio_kpis",
        metric: "^netRevenue",
        note: "No processing fees in the Partner API, so no net revenue.",
    },
    {
        case: "studio_kpis",
        metric: "^(refunds|revenueAfterRefunds|payments|lateCancels)",
        note: "Extra local metrics; hosted has none.",
    },
    {
        case: "sales_summary",
        metric: "^category",
        note: "Hosted counts a membership 'Subscription update' payment twice; local counts it once. Class pack unit counts can also differ by one.",
    },
    {
        case: "sales_summary",
        metric: "^pricingOption",
        note: "Same double-counted 'Subscription update' payment as the category breakdown.",
    },
    {
        case: "sales_summary",
        metric: "^source\\[(direct_traffic|Added by staff|guest_reservation)\\]",
        note: "The Partner API has no referrer, so staff-added clients are 'Added by staff' instead of hosted's traffic source.",
    },
    {
        case: "sales_summary",
        metric: "^source\\.previousTotal$",
        note: "Follows from the source labels above.",
    },
    {
        case: "clients_at_risk",
        metric: "^(contract_ending|cancel_pending|past_due_lost|churn_risk)\\.",
        note: "No contract end dates, scheduled cancellations, dunning outcomes or studio churn rules in the Partner API.",
    },
    {
        case: "clients_at_risk",
        metric: "^intro_expiring\\.",
        note: "Hosted treats intro offers as lasting 7 days; local uses the offer's real end date.",
    },
    {
        case: "clients_at_risk",
        metric: "^intro_stalled\\.",
        note: "Hosted also requires an internal 'conversion eligible' flag the Partner API lacks, so local can list a few more.",
    },
    {
        case: "clients_at_risk",
        metric: "^pack_expiring_unused\\.",
        note: "Hosted skips some packs by a rule that could not be reproduced (one known case: one credit left, no recent visits).",
    },
    {
        case: "clients_at_risk",
        metric: "^lapsed_regular\\.",
        note: "Hosted's rule also weighs whether visits were 'usually in the same class slot', which could not be reproduced; borderline regulars with varied slots can be listed locally only.",
    },
    {
        case: "studio_brief",
        metric: ".*",
        note: "Hosted shows at most 5 findings and drops small ones; local lists every rule it supports, and cannot see contract_ending or cancel_pending.",
    },
    {
        case: "catalog",
        metric: "^offerings$",
        note: "The Partner API /offerings endpoint returns nothing, so local rebuilds the catalog from purchase history (no cadence, includes retired offerings that still have holders).",
    },

    // Reports.
    {
        case: "report:(salesByClass|projections|classCheckIns|subscriptionsPayments|subscriptionMrrByMonth|subscriptionMrrByOfferingByMonth|retention|creditBalances|salesGiftCardsPromos|redemptionsGiftCards)",
        metric: ".*",
        note: "Not possible on the Partner API (payments not linked to classes or memberships; no billing schedules, MRR, facility check-ins, account credit or gift cards).",
    },
    {
        case: "(sales_summary|studio_kpis)",
        metric: "^(refunds|revenueAfterRefunds)",
        note: "Card refunds made in Stripe are not in the Partner API (its amount_refunded on card payments is account credit, reported as credited), so a month with a card refund has lower refunds locally.",
    },
    {
        case: "report:(salesAll|salesSuccessful|salesRefunds)",
        metric: "^agg\\.total_refunded$",
        note: "Card refunds made in Stripe are not in the Partner API, so they are missing from total_refunded.",
    },
    {
        case: "report:(reservationsAll|reservationsAttendance|attendanceAnalysis)",
        metric: "instructor",
        note: "The Partner API has no substitute teachers: a class keeps its scheduled instructor, while hosted credits the sub.",
    },
    {
        case: "report:(salesAll|salesSuccessful|salesRefunds|salesFailedInvoicePayments|salesByCategory|salesByPricingOption|salesTips)",
        metric: "^agg\\.(net_sales|fees|processing_fee)",
        note: "No processing fees in the Partner API.",
    },
    {
        case: "report:(salesByCategory|salesByPricingOption)",
        metric: ".*",
        note: "Hosted double-counts a 'Subscription update' payment.",
    },
    {
        case: "report:(subscriptionsCancelled|subscriptionsToCancel|subscriptionsPaused|subscriptionsAll)",
        metric: ".*",
        note: "Scheduled cancellations and pauses are not on active memberships in the Partner API.",
    },
    {
        case: "report:(reservationsAll|reservationsAttendance|classAttendance|attendanceAnalysis)",
        metric: "^agg\\.estimated_",
        note: "Hosted estimates revenue per visit from package prices and fees; the Partner API's estimate fields are always empty.",
    },
    {
        case: "report:reservationsAttendance",
        metric: "^rows$",
        note: "Hosted also groups by booking_location (booking channel) and payment method from its own records, which the Partner API lacks, so it has a few more, smaller rows; visit totals match.",
    },
    {
        case: "report:(salesAll|salesSuccessful|salesRefunds|salesFailedInvoicePayments|salesTips)",
        metric: "^agg\\.(transaction_fees|estimated_stripe_fees|gift_card_amount_applied|account_credit_applied|tax)$",
        note: "No fees, tax, gift cards or account credit in the Partner API (its tax field is always empty).",
    },
    {
        case: "report:subscriptionsRenewals",
        metric: ".*",
        note: "Draft and $0 membership invoices have no payment, so the Partner API can't see them; paid and open invoices match.",
    },
    {
        case: "report:expiredPackages",
        metric: ".*",
        note: "A handful of drop-in purchases hosted sees are missing from the Partner API.",
    },
    {
        case: "report:(introOffersAll|introOfferConversion)",
        metric: "^agg\\.(total_booking_count|total_percent_converted)",
        note: "Hosted counts bookings in a 7-day intro window; local uses the offer's real length.",
    },
    // Row field names (field:<name>, hosted fields missing locally).
    {
        case: "report:.*",
        metric: "^field:(partner_(id|timezone_setting|widget_name|display_locale|report_date_format|bucket))$",
        note: "Arketa's internal studio and display settings, not report data.",
    },
    {
        case: "report:(salesAll|salesSuccessful|salesRefunds|salesFailedInvoicePayments|salesTips)",
        metric: "^field:(transaction_fees|estimated_stripe_fees|tax_name|tax_rate|discount_amount|promo_code_id|gift_card_amount_applied|gift_card_used|account_credit_applied|account_credit_used|billing_.*|decline_code|order_id|seller_id|offering_id|revenue_category_ids|revenue_category_names|refund_date|failure_date|success_date)$",
        note: "Not in the Partner API's payment records (no fees, tax detail, discounts, gift cards, account credit use, billing address, decline codes, order ids, revenue categories, or refund/failure dates).",
    },
    {
        case: "report:.*",
        metric: "^field:tags_categories$",
        note: "Tag categories are not in the Partner API; tag_ids and tags are.",
    },
    {
        case: "report:(salesAll|salesSuccessful|salesRefunds|salesFailedInvoicePayments|salesTips|reservationsAll)",
        metric: "^field:(first_name|last_name)$",
        note: "client_name holds the full name.",
    },
    {
        case: "report:reservationsAll",
        metric: "^field:(checked_in_by.*|booking_location|is_recurring|transactional_sms_opt_in|email_marketing_opt_in|estimated_integration_revenue|gross_amount_paid|net_amount_paid|package_period_start|package_period_end|class_time_only)$",
        note: "Not in the Partner API, or always empty in its reservations export (amounts paid, package periods, marketing opt-in). class_time_local replaces class_time_only.",
    },
    {
        case: "report:(subscriptionsActive|subscriptionsAll|subscriptionsCancelled|subscriptionsToCancel|subscriptionsPaused)",
        metric: "^field:(activation_date|billing|billing_schedule_id|canceled|paused_by_stripe|contract_duration|contract_end_date|contract_ends_in_days|first_interval_visits|intro_renewed_at|is_counted_subscription|is_first_counted_subscription|subscription_counted_at|subscription_migration_id|is_trial|will_activate)$",
        note: "Billing schedules, contracts, trials and Arketa's subscription counting are not in the Partner API.",
    },
    {
        case: "report:clientsFirstVisit",
        metric: "^field:(original_milestone|first_visit_location_type|default_payment_method)$",
        note: "Not in the Partner API's reservations export.",
    },
    {
        case: "report:reservationsAttendance",
        metric: "^field:(booking_location|estimated_(gross|net|integration)_revenue.*)$",
        note: "No booking channel in the Partner API, and its per-visit revenue estimates are always empty.",
    },
    {
        case: "report:attendanceAnalysis",
        metric: "^field:(estimated_net_revenue|first_timer_retention)$",
        note: "Per-visit revenue estimates are always empty in the Partner API, and hosted's first_timer_retention rule is undocumented.",
    },
    {
        case: "report:attendanceAnalysis",
        metric: "^agg\\.(total_classes|total_available_spots)$",
        note: "Hosted counts a few more classes (and their spots) than the Partner API's class list returns for the month; visits and bookings match.",
    },
    {
        case: "report:clientVisitAverages",
        metric: "^field:(total_gym_check_ins|avg_gym_check_ins_per_period|total_on_demand|avg_on_demand_per_period)$",
        note: "Gym check-ins and on-demand views are not in the Partner API.",
    },
    {
        case: "report:clientsLastVisit",
        metric: "^field:(original_milestone|last_visit_location_type)$",
        note: "Not in the Partner API's reservations export.",
    },
    {
        case: "report:introOffersAll",
        metric: "^field:(other_purchases|is_conversion_eligible|total_percent_converted)$",
        note: "Hosted's conversion eligibility and per-row conversion fields are internal; introOfferConversion's percent_converted gives the rate.",
    },
    {
        case: "report:(subscriptionsActive|subscriptionsAll|subscriptionsCancelled|subscriptionsToCancel|subscriptionsPaused)",
        metric: "^field:(location_id|location_name)$",
        note: "Partner API purchases carry no location.",
    },
    {
        case: "report:(clientSources|clientLifecycleStages)",
        metric: ".*",
        note: "No referrer in the Partner API; lifecycle stage counts can lag hosted.",
    },
];

export function knownGap(caseId, metric) {
    return KNOWN_GAPS.find(
        (g) =>
            new RegExp(`^(${g.case})$`).test(caseId) &&
            new RegExp(g.metric).test(metric),
    );
}
