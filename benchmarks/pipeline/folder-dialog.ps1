param(
    [Parameter(Mandatory)][int]$AppProcessId,
    [Parameter(Mandatory)][string]$Folder
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (![IO.Directory]::Exists($Folder)) { throw 'Output directory is missing' }
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$owner = [Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, $AppProcessId)
$edit = [Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, '1148')
$editType = [Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
$fileNameHost = [Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, 'FileNameControlHost')
$ok = [Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, '1')
$ownedClasses = [Collections.Generic.HashSet[string]]::new()
$dialogIds = [Collections.Generic.HashSet[string]]::new()
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
    $windows = $element::RootElement.FindAll($scope::Children, $owner)
    foreach ($window in $windows) {
        [void]$ownedClasses.Add($window.Current.ClassName)
        if ($window.Current.ClassName -ne '#32770') { continue }
        $field = $window.FindFirst($scope::Descendants, $edit)
        if ($null -eq $field -or $field.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) {
            $hostControl = $window.FindFirst($scope::Descendants, $fileNameHost)
            if ($null -ne $hostControl) { $field = $hostControl.FindFirst($scope::Descendants, $editType) }
        }
        $submit = $window.FindFirst($scope::Descendants, $ok)
        if ($null -eq $field -or $null -eq $submit) {
            foreach ($control in $window.FindAll($scope::Descendants, $editType)) {
                [void]$dialogIds.Add($control.Current.AutomationId)
            }
            continue
        }
        $value = $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $value.SetValue($Folder)
        $action = $submit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        $action.Invoke()
        return
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
throw "PID $AppProcessId folder picker unavailable. Window classes: $($ownedClasses -join ', '). Dialog edit IDs: $($dialogIds -join ', ')."
