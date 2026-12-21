<#
.SYNOPSIS
  Registra en el Programador de Tareas de Windows el respaldo diario de SIGE Candy a las 03:00 AM.

.DESCRIPTION
  Pensado para la estación administrativa de Sucursal 2 Norte como respaldo local redundante
  adicional al workflow diario en la nube (.github/workflows/respaldo-diario-bd.yml).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\programar-respaldo-windows.ps1
#>

$ErrorActionPreference = 'Stop'

$ProyectoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$ScriptRespaldo = Join-Path $ProyectoDir 'scripts\respaldo-diario-bd.mjs'
$NombreTarea = 'SIGE-Candy-Respaldo-Diario-03AM'

$Accion = New-ScheduledTaskAction `
  -Execute $NodeExe `
  -Argument "`"$ScriptRespaldo`" --dir=`"$ProyectoDir\backups`" --retencion=30" `
  -WorkingDirectory $ProyectoDir

$Disparador = New-ScheduledTaskTrigger -Daily -At 3:00AM
$Config = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask `
  -TaskName $NombreTarea `
  -Action $Accion `
  -Trigger $Disparador `
  -Settings $Config `
  -Description 'Respaldo automático diario (03:00 AM) de la base de datos de Dulcerías Candy / SIGE Candy con huella SHA-256.' `
  -Force | Out-Null

Write-Host "[OK] Tarea programada '$NombreTarea' registrada para ejecutarse diariamente a las 03:00 AM." -ForegroundColor Green
Write-Host "     Carpeta de destino: $ProyectoDir\backups"
