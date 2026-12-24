define class Abuela as Custom

	#if .f.
		local this as Abuela of Base.prg
	#endif

	&& Cadena de herencia de tres niveles para probar la completion de overrides.

	oCache = null

	*-----------------------------------------------------------------------------------------
	NOTE	[Contrato] Arma el contenido y avisa si hubo cambios. ;
			Parametros: ;
				tcModo - Modo de armado. ;
				tnVeces - Cuantas pasadas. ;
			Retorna: Boolean - .T. si cambio algo.
	function Armar( tcModo as String, tnVeces as Integer ) as Boolean
		return .f.
	endfunc

	*-----------------------------------------------------------------------------------------
	protected function Preparar( tcModo as String ) as String
		return tcModo
	endfunc

	*-----------------------------------------------------------------------------------------
	hidden function Secreta() as Void
		&& No se puede sobrescribir desde una hija.
	endfunc

	*-----------------------------------------------------------------------------------------
	procedure Avisar( tcTexto as String )
		&& Sin retorno y con endproc.
	endproc

	*-----------------------------------------------------------------------------------------
	function Refrescar() as Void
		&& Sin parametros y sin retorno.
	endfunc

	*-----------------------------------------------------------------------------------------
	function Validar() as Boolean
		&& La sobrescribe Madre: gana la de Madre.
		return .t.
	endfunc

	*-----------------------------------------------------------------------------------------
	function oCache_Access() as Custom
		return this.oCache
	endfunc
enddefine
