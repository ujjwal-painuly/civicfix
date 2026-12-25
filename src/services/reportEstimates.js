const REPORT_ESTIMATES = Object.freeze({
  'Road damage': Object.freeze({ estimatedCost: 18000, estimatedHours: 7 }),
  'Streetlight': Object.freeze({ estimatedCost: 8000, estimatedHours: 3 }),
  'Waste': Object.freeze({ estimatedCost: 4000, estimatedHours: 2 }),
  'Water leak': Object.freeze({ estimatedCost: 26000, estimatedHours: 9 }),
  'Accessibility': Object.freeze({ estimatedCost: 14000, estimatedHours: 6 }),
  'Other': Object.freeze({ estimatedCost: 10000, estimatedHours: 4 })
});

function getReportEstimate(category) {
  return REPORT_ESTIMATES[category] || null;
}

module.exports = { REPORT_ESTIMATES, getReportEstimate };
